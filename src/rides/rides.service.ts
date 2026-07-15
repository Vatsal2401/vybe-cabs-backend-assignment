import { Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { Repository } from 'typeorm';
import type { Redis } from 'ioredis';
import { Ride } from './entities/ride.entity';
import { RideOffer } from './entities/ride-offer.entity';
import { RideStatus } from '../common/enums/ride-status.enum';
import { RideOfferStatus } from '../common/enums/ride-offer-status.enum';
import { GeoSearchService } from '../matching/geo-search.service';
import { REDIS_CLIENT, REDIS_KEYS } from '../redis/redis.constants';
import { RedisScriptsService } from '../redis/redis-scripts.service';
import { RidesGateway } from './rides.gateway';
import { CreateRideDto } from './dto/create-ride.dto';
import { AppConfig } from '../config/app-config';
import {
  RIDE_TIMEOUT_QUEUE,
  RideTimeoutJobData,
} from '../queue/queue.constants';

@Injectable()
export class RidesService {
  private readonly logger = new Logger(RidesService.name);
  private readonly matching: AppConfig['matching'];

  constructor(
    @InjectRepository(Ride) private readonly rideRepo: Repository<Ride>,
    @InjectRepository(RideOffer)
    private readonly offerRepo: Repository<RideOffer>,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly redisScripts: RedisScriptsService,
    private readonly geoSearch: GeoSearchService,
    private readonly gateway: RidesGateway,
    private readonly config: ConfigService<{ app: AppConfig }>,
    @InjectQueue(RIDE_TIMEOUT_QUEUE)
    private readonly timeoutQueue: Queue<RideTimeoutJobData>,
  ) {
    this.matching = this.config.get<AppConfig>('app')!.matching;
  }

  async findOne(id: string): Promise<Ride> {
    const ride = await this.rideRepo.findOne({ where: { id } });
    if (!ride) throw new NotFoundException(`Ride ${id} not found`);
    return ride;
  }

  findOffers(rideId: string): Promise<RideOffer[]> {
    return this.offerRepo.find({
      where: { rideId },
      order: { attemptNumber: 'ASC', offeredAt: 'ASC' },
    });
  }

  async requestRide(dto: CreateRideDto): Promise<Ride> {
    let ride = this.rideRepo.create({
      riderId: dto.riderId,
      pickupLat: dto.pickupLat,
      pickupLng: dto.pickupLng,
      dropLat: dto.dropLat,
      dropLng: dto.dropLng,
      status: RideStatus.REQUESTED,
      attemptCount: 0,
    });
    ride = await this.rideRepo.save(ride);

    await this.searchAndOffer(ride, 1);
    return this.findOne(ride.id);
  }

  /**
   * Finds the next batch of candidate drivers (excluding anyone already offered
   * this ride in a prior attempt), persists the offer batch, and opens the ride
   * up for acceptance in Redis. If no candidates remain, the ride is finalized
   * as NO_DRIVERS_AVAILABLE. Used both for the initial offer and for retries
   * driven by RideTimeoutProcessor.
   */
  async searchAndOffer(ride: Ride, attempt: number): Promise<RideStatus> {
    const previouslyOffered = await this.offerRepo.find({
      where: { rideId: ride.id },
      select: ['driverId'],
    });
    const excludeIds = previouslyOffered.map((o) => o.driverId);

    const candidates = await this.geoSearch.findNearbyAvailable(
      ride.pickupLat,
      ride.pickupLng,
      this.matching.searchRadiusKm,
      this.matching.offerBatchSize,
      excludeIds,
    );

    if (candidates.length === 0) {
      ride.status = RideStatus.NO_DRIVERS_AVAILABLE;
      await this.rideRepo.save(ride);
      await this.redis.hset(REDIS_KEYS.ride(ride.id), {
        status: RideStatus.NO_DRIVERS_AVAILABLE,
      });
      this.logger.log(
        `Ride ${ride.id}: no drivers available at attempt ${attempt}`,
      );
      return RideStatus.NO_DRIVERS_AVAILABLE;
    }

    const offers = candidates.map((c) =>
      this.offerRepo.create({
        rideId: ride.id,
        driverId: c.driverId,
        attemptNumber: attempt,
        status: RideOfferStatus.OFFERED,
        distanceKm: c.distanceKm,
      }),
    );
    await this.offerRepo.save(offers);

    const offeredKey = REDIS_KEYS.rideOffered(ride.id);
    const rideKey = REDIS_KEYS.ride(ride.id);
    const driverIds = candidates.map((c) => c.driverId);

    // Populate this attempt's eligible-driver set BEFORE flipping status to
    // SEARCHING, so no accept can ever observe SEARCHING with a stale/empty set.
    await this.redis.del(offeredKey);
    await this.redis.sadd(offeredKey, ...driverIds);
    await this.redis.hset(rideKey, {
      status: RideStatus.SEARCHING,
      winner: '',
      attempt: String(attempt),
    });

    ride.status = RideStatus.SEARCHING;
    ride.attemptCount = attempt;
    await this.rideRepo.save(ride);

    const timeoutMs = this.matching.acceptTimeoutMs;
    await this.timeoutQueue.add(
      'ride-timeout',
      { rideId: ride.id, attempt },
      {
        delay: timeoutMs,
        jobId: `${ride.id}-${attempt}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );

    for (const c of candidates) {
      this.gateway.emitOfferToDriver(c.driverId, {
        rideId: ride.id,
        attempt,
        pickupLat: ride.pickupLat,
        pickupLng: ride.pickupLng,
        distanceKm: c.distanceKm,
        expiresInMs: timeoutMs,
      });
    }

    this.logger.log(
      `Ride ${ride.id}: offered to [${driverIds.join(', ')}] (attempt ${attempt})`,
    );
    return RideStatus.SEARCHING;
  }

  /**
   * A driver explicitly declining an offer. Marks the audit row and removes
   * them from the current attempt's eligible-to-accept set so a subsequent
   * accept call from the same driver is rejected as NOT_OFFERED. Bookkeeping
   * only — the concurrency guarantee doesn't depend on rejects being processed
   * promptly, only on the accept-ride Lua CAS.
   */
  async rejectOffer(rideId: string, driverId: string): Promise<void> {
    await this.offerRepo.update(
      { rideId, driverId, status: RideOfferStatus.OFFERED },
      { status: RideOfferStatus.REJECTED, respondedAt: new Date() },
    );
    await this.redis.srem(REDIS_KEYS.rideOffered(rideId), driverId);
  }

  /**
   * Cancels the pending timeout job for a ride/attempt (best-effort — called
   * once a ride is assigned so the delayed job doesn't fire needlessly later).
   */
  async cancelTimeoutJob(rideId: string, attempt: number): Promise<void> {
    const job = await this.timeoutQueue.getJob(`${rideId}-${attempt}`);
    if (job) await job.remove().catch(() => undefined);
  }

  /**
   * Invoked by RideTimeoutProcessor when a ride's accept window expires with
   * no winner. Atomically claims the ride via begin-expiry.lua (a no-op if the
   * ride was assigned or moved on in the meantime — see accept-ride.lua's
   * symmetric CAS on the same hash), expires this attempt's offers, and either
   * retries with the next batch of drivers or finalizes the ride as TIMEOUT.
   */
  async handleTimeout(rideId: string, attempt: number): Promise<void> {
    const rideKey = REDIS_KEYS.ride(rideId);
    const [result, prevStatus] = await this.redisScripts.beginExpiry(
      rideKey,
      attempt,
    );

    if (result === 'NOOP') {
      this.logger.debug(
        `Ride ${rideId}: timeout job for attempt ${attempt} no-op (status=${prevStatus})`,
      );
      return;
    }

    const ride = await this.rideRepo.findOne({ where: { id: rideId } });
    if (!ride) return;

    await this.offerRepo.update(
      { rideId, attemptNumber: attempt, status: RideOfferStatus.OFFERED },
      { status: RideOfferStatus.EXPIRED, respondedAt: new Date() },
    );
    const expiredOffers = await this.offerRepo.find({
      where: { rideId, attemptNumber: attempt },
    });
    const expiredDriverIds = expiredOffers.map((o) => o.driverId);

    if (attempt >= this.matching.maxAttempts) {
      ride.status = RideStatus.TIMEOUT;
      await this.rideRepo.save(ride);
      await this.redis.hset(rideKey, { status: RideStatus.TIMEOUT });
      this.gateway.emitExpired(expiredDriverIds, {
        rideId,
        attempt,
        reason: 'TIMEOUT',
      });
      this.logger.log(`Ride ${rideId}: TIMEOUT after ${attempt} attempt(s)`);
      return;
    }

    const nextStatus = await this.searchAndOffer(ride, attempt + 1);
    const reason =
      nextStatus === RideStatus.SEARCHING ? 'RETRY' : 'NO_DRIVERS_AVAILABLE';
    this.gateway.emitExpired(expiredDriverIds, { rideId, attempt, reason });
  }
}

import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Ride } from './entities/ride.entity';
import { RideOffer } from './entities/ride-offer.entity';
import { RideStatus } from '../common/enums/ride-status.enum';
import { RideOfferStatus } from '../common/enums/ride-offer-status.enum';
import { DriverStatus } from '../common/enums/driver-status.enum';
import { Driver } from '../drivers/entities/driver.entity';
import { REDIS_KEYS } from '../redis/redis.constants';
import { RedisScriptsService } from '../redis/redis-scripts.service';
import { RidesGateway } from './rides.gateway';
import { RidesService } from './rides.service';

export interface AcceptRideResponse {
  accepted: boolean;
  rideId: string;
  driverId: string;
  message: string;
}

@Injectable()
export class AcceptRideService {
  private readonly logger = new Logger(AcceptRideService.name);

  constructor(
    @InjectRepository(Ride) private readonly rideRepo: Repository<Ride>,
    @InjectRepository(RideOffer)
    private readonly offerRepo: Repository<RideOffer>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly redisScripts: RedisScriptsService,
    private readonly gateway: RidesGateway,
    private readonly ridesService: RidesService,
  ) {}

  async acceptRide(
    rideId: string,
    driverId: string,
  ): Promise<AcceptRideResponse> {
    const rideExists = await this.rideRepo.exist({ where: { id: rideId } });
    if (!rideExists) throw new NotFoundException(`Ride ${rideId} not found`);

    const rideKey = REDIS_KEYS.ride(rideId);
    const availableKey = REDIS_KEYS.driversAvailable;
    const offeredKey = REDIS_KEYS.rideOffered(rideId);

    const [result, info, attemptStr] = await this.redisScripts.acceptRide(
      rideKey,
      availableKey,
      offeredKey,
      driverId,
    );
    const attempt = parseInt(attemptStr || '0', 10);

    switch (result) {
      case 'WON':
        await this.persistAssignment(rideId, driverId, attempt);
        await this.ridesService.cancelTimeoutJob(rideId, attempt);
        await this.notifyAssigned(rideId, driverId, attempt);
        this.logger.log(
          `Ride ${rideId}: WON by driver ${driverId} (attempt ${attempt})`,
        );
        return {
          accepted: true,
          rideId,
          driverId,
          message: 'Ride assigned to you',
        };

      case 'ALREADY_WINNER':
        return {
          accepted: true,
          rideId,
          driverId,
          message:
            'Already assigned to you (idempotent replay of a previous accept)',
        };

      case 'LOST':
        throw new ConflictException(
          `Ride ${rideId} was already assigned to another driver`,
        );

      case 'CLOSED':
        throw new ConflictException(
          `Ride ${rideId} is no longer accepting offers (status=${info})`,
        );

      case 'NOT_OFFERED':
        throw new ConflictException(
          `Ride ${rideId} was not offered to driver ${driverId} in the current attempt (offer may be stale)`,
        );

      case 'UNAVAILABLE':
        throw new ConflictException(
          `Driver ${driverId} is not currently marked available`,
        );

      default:
        throw new ConflictException(
          `Unable to process accept for ride ${rideId}`,
        );
    }
  }

  /**
   * Persists the outcome that Redis has already atomically decided. Runs in a
   * single transaction; if this fails after the Lua CAS succeeded, the Redis
   * state (the actual concurrency guarantee) is unaffected — no other driver
   * can win this ride regardless — only the durable read-model would lag,
   * which is an acceptable, documented gap for this project's scope.
   */
  private async persistAssignment(
    rideId: string,
    driverId: string,
    attempt: number,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      await manager.update(
        Ride,
        { id: rideId },
        {
          status: RideStatus.ASSIGNED,
          assignedDriverId: driverId,
          assignedAt: new Date(),
        },
      );

      await manager.update(
        RideOffer,
        { rideId, driverId, attemptNumber: attempt },
        { status: RideOfferStatus.ACCEPTED, respondedAt: new Date() },
      );

      await manager
        .createQueryBuilder()
        .update(RideOffer)
        .set({ status: RideOfferStatus.EXPIRED, respondedAt: new Date() })
        .where('rideId = :rideId', { rideId })
        .andWhere('attemptNumber = :attempt', { attempt })
        .andWhere('driverId != :driverId', { driverId })
        .andWhere('status = :status', { status: RideOfferStatus.OFFERED })
        .execute();

      await manager.update(
        Driver,
        { id: driverId },
        { status: DriverStatus.BUSY },
      );
    });
  }

  private async notifyAssigned(
    rideId: string,
    driverId: string,
    attempt: number,
  ): Promise<void> {
    const ride = await this.rideRepo.findOne({ where: { id: rideId } });
    if (!ride) return;

    const offers = await this.offerRepo.find({
      where: { rideId, attemptNumber: attempt },
    });
    const otherDriverIds = offers
      .map((o) => o.driverId)
      .filter((id) => id !== driverId);

    this.gateway.emitAssigned([driverId, ...otherDriverIds], ride.riderId, {
      rideId,
      driverId,
    });
  }
}

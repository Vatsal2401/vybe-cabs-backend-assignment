import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT, REDIS_KEYS } from '../redis/redis.constants';

export interface NearbyDriver {
  driverId: string;
  distanceKm: number;
  lat: number;
  lng: number;
}

@Injectable()
export class GeoSearchService {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  updateLocation(driverId: string, lat: number, lng: number): Promise<number> {
    return this.redis.geoadd(REDIS_KEYS.driversGeo, lng, lat, driverId);
  }

  removeLocation(driverId: string): Promise<number> {
    return this.redis.zrem(REDIS_KEYS.driversGeo, driverId);
  }

  markAvailable(driverId: string): Promise<number> {
    return this.redis.sadd(REDIS_KEYS.driversAvailable, driverId);
  }

  markUnavailable(driverId: string): Promise<number> {
    return this.redis.srem(REDIS_KEYS.driversAvailable, driverId);
  }

  isAvailable(driverId: string): Promise<boolean> {
    return this.redis
      .sismember(REDIS_KEYS.driversAvailable, driverId)
      .then((v) => v === 1);
  }

  /**
   * Nearest currently-available drivers to (lat, lng), nearest first, excluding
   * any driverId already in `exclude`. Over-fetches from GEOSEARCH so that after
   * filtering out unavailable/excluded drivers there's still `limit` candidates
   * left when possible.
   */
  async findNearbyAvailable(
    lat: number,
    lng: number,
    radiusKm: number,
    limit: number,
    exclude: string[] = [],
  ): Promise<NearbyDriver[]> {
    const excludeSet = new Set(exclude);
    const overFetchCount = Math.max(limit * 5, 25);

    const raw = (await this.redis.geosearch(
      REDIS_KEYS.driversGeo,
      'FROMLONLAT',
      lng,
      lat,
      'BYRADIUS',
      radiusKm,
      'km',
      'ASC',
      'COUNT',
      overFetchCount,
      'WITHCOORD',
      'WITHDIST',
    )) as unknown as [string, string, [string, string]][];

    if (raw.length === 0) return [];

    const availableIds = new Set(
      await this.redis.smembers(REDIS_KEYS.driversAvailable),
    );

    const candidates: NearbyDriver[] = [];
    for (const [driverId, distanceStr, [lngStr, latStr]] of raw) {
      if (excludeSet.has(driverId) || !availableIds.has(driverId)) continue;
      candidates.push({
        driverId,
        distanceKm: parseFloat(distanceStr),
        lat: parseFloat(latStr),
        lng: parseFloat(lngStr),
      });
      if (candidates.length >= limit) break;
    }

    return candidates;
  }
}

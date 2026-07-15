import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Redis } from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

export type AcceptRideResult = [
  'WON' | 'ALREADY_WINNER' | 'LOST' | 'CLOSED' | 'NOT_OFFERED' | 'UNAVAILABLE',
  string,
  string,
];
export type BeginExpiryResult = ['CLAIMED' | 'NOOP', string, string];

interface RedisWithScripts extends Redis {
  acceptRide(
    rideKey: string,
    availableKey: string,
    offeredKey: string,
    driverId: string,
  ): Promise<AcceptRideResult>;
  beginExpiry(rideKey: string, attempt: string): Promise<BeginExpiryResult>;
}

@Injectable()
export class RedisScriptsService implements OnModuleInit {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: RedisWithScripts) {}

  onModuleInit() {
    const scriptsDir = join(__dirname, 'scripts');

    this.redis.defineCommand('acceptRide', {
      numberOfKeys: 3,
      lua: readFileSync(join(scriptsDir, 'accept-ride.lua'), 'utf8'),
    });

    this.redis.defineCommand('beginExpiry', {
      numberOfKeys: 1,
      lua: readFileSync(join(scriptsDir, 'begin-expiry.lua'), 'utf8'),
    });
  }

  acceptRide(
    rideKey: string,
    availableKey: string,
    offeredKey: string,
    driverId: string,
  ): Promise<AcceptRideResult> {
    return this.redis.acceptRide(rideKey, availableKey, offeredKey, driverId);
  }

  beginExpiry(rideKey: string, attempt: number): Promise<BeginExpiryResult> {
    return this.redis.beginExpiry(rideKey, String(attempt));
  }
}

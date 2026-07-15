import { Global, Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { AppConfig } from '../config/app-config';
import { REDIS_CLIENT } from './redis.constants';
import { RedisScriptsService } from './redis-scripts.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService<{ app: AppConfig }>) => {
        const { redis } = config.get<AppConfig>('app')!;
        return new Redis({ host: redis.host, port: redis.port });
      },
    },
    RedisScriptsService,
  ],
  exports: [REDIS_CLIENT, RedisScriptsService],
})
export class RedisModule {}

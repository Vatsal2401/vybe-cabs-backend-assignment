import { Global, Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AppConfig } from '../config/app-config';

/**
 * Owns the BullMQ Redis connection config only. Individual feature modules
 * (e.g. RidesModule) register their own queues via BullModule.registerQueue
 * and host their own processors, so this module never needs to depend on
 * them — avoids a circular dependency between "the queue" and "the service
 * that both produces and consumes its jobs."
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<{ app: AppConfig }>) => {
        const { redis } = config.get<AppConfig>('app')!;
        return { connection: { host: redis.host, port: redis.port } };
      },
    }),
  ],
})
export class QueueModule {}

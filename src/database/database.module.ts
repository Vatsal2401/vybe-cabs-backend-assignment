import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AppConfig } from '../config/app-config';
import { Rider } from '../riders/entities/rider.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { Ride } from '../rides/entities/ride.entity';
import { RideOffer } from '../rides/entities/ride-offer.entity';

@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService<{ app: AppConfig }>) => {
        const { postgres } = config.get<AppConfig>('app')!;
        return {
          type: 'postgres',
          host: postgres.host,
          port: postgres.port,
          username: postgres.username,
          password: postgres.password,
          database: postgres.database,
          entities: [Rider, Driver, Ride, RideOffer],
          // Take-home scope: schema is created via synchronize against a fresh
          // docker-compose Postgres instance. A production deployment would
          // replace this with versioned TypeORM migrations.
          synchronize: true,
        };
      },
    }),
  ],
})
export class DatabaseModule {}

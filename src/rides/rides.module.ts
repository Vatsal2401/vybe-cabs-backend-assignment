import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { Ride } from './entities/ride.entity';
import { RideOffer } from './entities/ride-offer.entity';
import { Driver } from '../drivers/entities/driver.entity';
import { RidesService } from './rides.service';
import { AcceptRideService } from './accept-ride.service';
import { RidesController } from './rides.controller';
import { RidesGateway } from './rides.gateway';
import { RideTimeoutProcessor } from './ride-timeout.processor';
import { MatchingModule } from '../matching/matching.module';
import { RIDE_TIMEOUT_QUEUE } from '../queue/queue.constants';

@Module({
  imports: [
    TypeOrmModule.forFeature([Ride, RideOffer, Driver]),
    MatchingModule,
    BullModule.registerQueue({ name: RIDE_TIMEOUT_QUEUE }),
  ],
  providers: [
    RidesService,
    AcceptRideService,
    RidesGateway,
    RideTimeoutProcessor,
  ],
  controllers: [RidesController],
  exports: [RidesService],
})
export class RidesModule {}

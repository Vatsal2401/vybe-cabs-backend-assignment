import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { RideOfferStatus } from '../../common/enums/ride-offer-status.enum';
import { Ride } from './ride.entity';
import { Driver } from '../../drivers/entities/driver.entity';

@Entity('ride_offers')
@Index(['rideId', 'driverId', 'attemptNumber'], { unique: true })
export class RideOffer {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'ride_id' })
  rideId: string;

  @ManyToOne(() => Ride, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'ride_id' })
  ride: Ride;

  @Column({ name: 'driver_id' })
  driverId: string;

  @ManyToOne(() => Driver, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'driver_id' })
  driver: Driver;

  @Column({ name: 'attempt_number' })
  attemptNumber: number;

  @Column({
    type: 'enum',
    enum: RideOfferStatus,
    default: RideOfferStatus.OFFERED,
  })
  status: RideOfferStatus;

  @Column({ name: 'distance_km', type: 'double precision', nullable: true })
  distanceKm?: number;

  @CreateDateColumn({ name: 'offered_at' })
  offeredAt: Date;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt?: Date;
}

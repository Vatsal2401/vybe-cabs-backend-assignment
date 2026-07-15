import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { RideStatus } from '../../common/enums/ride-status.enum';
import { Rider } from '../../riders/entities/rider.entity';
import { Driver } from '../../drivers/entities/driver.entity';

@Entity('rides')
export class Ride {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'rider_id' })
  riderId: string;

  @ManyToOne(() => Rider, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'rider_id' })
  rider: Rider;

  @Column({ name: 'pickup_lat', type: 'double precision' })
  pickupLat: number;

  @Column({ name: 'pickup_lng', type: 'double precision' })
  pickupLng: number;

  @Column({ name: 'drop_lat', type: 'double precision', nullable: true })
  dropLat?: number;

  @Column({ name: 'drop_lng', type: 'double precision', nullable: true })
  dropLng?: number;

  @Column({ type: 'enum', enum: RideStatus, default: RideStatus.REQUESTED })
  status: RideStatus;

  @Column({ name: 'assigned_driver_id', nullable: true })
  assignedDriverId?: string;

  @ManyToOne(() => Driver, { nullable: true })
  @JoinColumn({ name: 'assigned_driver_id' })
  assignedDriver?: Driver;

  @Column({ name: 'attempt_count', default: 0 })
  attemptCount: number;

  @CreateDateColumn({ name: 'created_at' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at' })
  updatedAt: Date;

  @Column({ name: 'assigned_at', type: 'timestamptz', nullable: true })
  assignedAt?: Date;
}

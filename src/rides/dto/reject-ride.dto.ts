import { IsUUID } from 'class-validator';

export class RejectRideDto {
  @IsUUID()
  driverId: string;
}

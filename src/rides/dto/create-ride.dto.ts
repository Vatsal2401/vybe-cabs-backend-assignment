import { IsLatitude, IsLongitude, IsOptional, IsUUID } from 'class-validator';

export class CreateRideDto {
  @IsUUID()
  riderId: string;

  @IsLatitude()
  pickupLat: number;

  @IsLongitude()
  pickupLng: number;

  @IsOptional()
  @IsLatitude()
  dropLat?: number;

  @IsOptional()
  @IsLongitude()
  dropLng?: number;
}

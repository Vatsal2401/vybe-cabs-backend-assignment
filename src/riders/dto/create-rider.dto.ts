import { IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class CreateRiderDto {
  @IsString()
  @IsNotEmpty()
  name: string;

  @IsOptional()
  @IsString()
  phone?: string;
}

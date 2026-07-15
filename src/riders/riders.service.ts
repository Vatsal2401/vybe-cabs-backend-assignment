import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Rider } from './entities/rider.entity';
import { CreateRiderDto } from './dto/create-rider.dto';

@Injectable()
export class RidersService {
  constructor(
    @InjectRepository(Rider) private readonly riderRepo: Repository<Rider>,
  ) {}

  create(dto: CreateRiderDto): Promise<Rider> {
    return this.riderRepo.save(this.riderRepo.create(dto));
  }

  findAll(): Promise<Rider[]> {
    return this.riderRepo.find();
  }

  async findOne(id: string): Promise<Rider> {
    const rider = await this.riderRepo.findOne({ where: { id } });
    if (!rider) throw new NotFoundException(`Rider ${id} not found`);
    return rider;
  }
}

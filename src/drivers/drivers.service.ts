import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Driver } from './entities/driver.entity';
import { DriverStatus } from '../common/enums/driver-status.enum';
import { GeoSearchService } from '../matching/geo-search.service';
import { CreateDriverDto } from './dto/create-driver.dto';

@Injectable()
export class DriversService {
  constructor(
    @InjectRepository(Driver) private readonly driverRepo: Repository<Driver>,
    private readonly geoSearch: GeoSearchService,
  ) {}

  create(dto: CreateDriverDto): Promise<Driver> {
    const driver = this.driverRepo.create({
      ...dto,
      status: DriverStatus.OFFLINE,
    });
    return this.driverRepo.save(driver);
  }

  async findOne(id: string): Promise<Driver> {
    const driver = await this.driverRepo.findOne({ where: { id } });
    if (!driver) throw new NotFoundException(`Driver ${id} not found`);
    return driver;
  }

  findAll(): Promise<Driver[]> {
    return this.driverRepo.find();
  }

  async updateLocation(id: string, lat: number, lng: number): Promise<Driver> {
    const driver = await this.findOne(id);
    await this.geoSearch.updateLocation(id, lat, lng);
    driver.lastLat = lat;
    driver.lastLng = lng;
    return this.driverRepo.save(driver);
  }

  async updateStatus(id: string, status: DriverStatus): Promise<Driver> {
    const driver = await this.findOne(id);
    driver.status = status;
    await this.driverRepo.save(driver);

    if (status === DriverStatus.AVAILABLE) {
      await this.geoSearch.markAvailable(id);
    } else {
      await this.geoSearch.markUnavailable(id);
    }

    return driver;
  }
}

import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { RidesService } from './rides.service';
import { AcceptRideService } from './accept-ride.service';
import { CreateRideDto } from './dto/create-ride.dto';
import { AcceptRideDto } from './dto/accept-ride.dto';
import { RejectRideDto } from './dto/reject-ride.dto';

@Controller('rides')
export class RidesController {
  constructor(
    private readonly ridesService: RidesService,
    private readonly acceptRideService: AcceptRideService,
  ) {}

  @Post()
  requestRide(@Body() dto: CreateRideDto) {
    return this.ridesService.requestRide(dto);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.ridesService.findOne(id);
  }

  @Get(':id/offers')
  findOffers(@Param('id') id: string) {
    return this.ridesService.findOffers(id);
  }

  @Post(':id/accept')
  accept(@Param('id') id: string, @Body() dto: AcceptRideDto) {
    return this.acceptRideService.acceptRide(id, dto.driverId);
  }

  @Post(':id/reject')
  async reject(@Param('id') id: string, @Body() dto: RejectRideDto) {
    await this.ridesService.rejectOffer(id, dto.driverId);
    return { rejected: true, rideId: id, driverId: dto.driverId };
  }
}

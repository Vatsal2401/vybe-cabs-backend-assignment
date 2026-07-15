import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { RidesService } from './rides.service';
import {
  RIDE_TIMEOUT_QUEUE,
  RideTimeoutJobData,
} from '../queue/queue.constants';

@Processor(RIDE_TIMEOUT_QUEUE)
export class RideTimeoutProcessor extends WorkerHost {
  private readonly logger = new Logger(RideTimeoutProcessor.name);

  constructor(private readonly ridesService: RidesService) {
    super();
  }

  async process(job: Job<RideTimeoutJobData>): Promise<void> {
    const { rideId, attempt } = job.data;
    this.logger.debug(
      `Processing timeout for ride ${rideId} attempt ${attempt}`,
    );
    await this.ridesService.handleTimeout(rideId, attempt);
  }
}

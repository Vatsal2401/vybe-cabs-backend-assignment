export const RIDE_TIMEOUT_QUEUE = 'ride-timeout';

export interface RideTimeoutJobData {
  rideId: string;
  attempt: number;
}

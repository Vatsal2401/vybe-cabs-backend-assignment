export const REDIS_CLIENT = 'REDIS_CLIENT';

export const REDIS_KEYS = {
  driversGeo: 'drivers:geo',
  driversAvailable: 'drivers:available',
  ride: (rideId: string) => `ride:${rideId}`,
  rideOffered: (rideId: string) => `ride:${rideId}:offered`,
};

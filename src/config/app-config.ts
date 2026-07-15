export interface AppConfig {
  port: number;
  postgres: {
    host: string;
    port: number;
    username: string;
    password: string;
    database: string;
  };
  redis: {
    host: string;
    port: number;
  };
  matching: {
    offerBatchSize: number;
    searchRadiusKm: number;
    acceptTimeoutMs: number;
    maxAttempts: number;
  };
}

export default (): AppConfig => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  postgres: {
    host: process.env.POSTGRES_HOST ?? 'localhost',
    port: parseInt(process.env.POSTGRES_PORT ?? '5432', 10),
    username: process.env.POSTGRES_USER ?? 'vybe',
    password: process.env.POSTGRES_PASSWORD ?? 'vybe',
    database: process.env.POSTGRES_DB ?? 'vybe_cabs',
  },
  redis: {
    host: process.env.REDIS_HOST ?? 'localhost',
    port: parseInt(process.env.REDIS_PORT ?? '6379', 10),
  },
  matching: {
    offerBatchSize: parseInt(process.env.DRIVER_OFFER_BATCH_SIZE ?? '3', 10),
    searchRadiusKm: parseFloat(process.env.DRIVER_SEARCH_RADIUS_KM ?? '5'),
    acceptTimeoutMs: parseInt(
      process.env.RIDE_ACCEPT_TIMEOUT_MS ?? '15000',
      10,
    ),
    maxAttempts: parseInt(process.env.RIDE_MAX_ATTEMPTS ?? '3', 10),
  },
});

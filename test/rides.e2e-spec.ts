import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from '../src/app.module';

/**
 * End-to-end proof of the assignment's critical evaluation parameter: when
 * multiple drivers accept the same ride concurrently, exactly one succeeds.
 * Runs against a real Postgres + Redis (docker-compose) - this is an
 * integration test of the actual Lua CAS, not a mock.
 */
describe('Ride concurrency (e2e)', () => {
  let app: INestApplication<App>;
  const ORIGIN = { lat: 12.9716, lng: 77.5946 };

  // Random per test (not a fixed offset) - re-running this suite against a
  // long-lived dev database must never let one run's leftover AVAILABLE
  // drivers collide with another run's (or another test's) coordinates.
  // A ~5-degree spread (~500km, far beyond DRIVER_SEARCH_RADIUS_KM) makes
  // collisions between independent runs negligible.
  function randomOrigin(): { lat: number; lng: number } {
    return { lat: ORIGIN.lat + (Math.random() - 0.5) * 10, lng: ORIGIN.lng + (Math.random() - 0.5) * 10 };
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  async function createRider(): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/riders')
      .send({ name: `Rider-${Date.now()}-${Math.random()}` })
      .expect(201);
    return res.body.id;
  }

  async function createAvailableDriver(
    tag: string,
    origin: { lat: number; lng: number } = ORIGIN,
  ): Promise<string> {
    const created = await request(app.getHttpServer())
      .post('/drivers')
      .send({ name: `Driver-${tag}` })
      .expect(201);
    const driverId = created.body.id;

    await request(app.getHttpServer())
      .post(`/drivers/${driverId}/location`)
      .send({
        lat: origin.lat + (Math.random() - 0.5) * 0.01,
        lng: origin.lng + (Math.random() - 0.5) * 0.01,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/drivers/${driverId}/status`)
      .send({ status: 'AVAILABLE' })
      .expect(201);

    return driverId;
  }

  it('assigns a ride to exactly one driver out of many concurrent acceptors', async () => {
    // Each test gets its own well-separated cluster (>> DRIVER_SEARCH_RADIUS_KM
    // apart) so a prior test's losing (still-AVAILABLE) drivers can never bleed
    // into this test's offer batch - that would be cross-test contamination, a
    // different bug entirely from the one this suite is isolating.
    const origin = randomOrigin();
    const riderId = await createRider();
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        createAvailableDriver(`race-${i}-${Math.random()}`, origin),
      ),
    );

    const rideRes = await request(app.getHttpServer())
      .post('/rides')
      .send({ riderId, pickupLat: origin.lat, pickupLng: origin.lng })
      .expect(201);
    const rideId = rideRes.body.id;

    const offersRes = await request(app.getHttpServer())
      .get(`/rides/${rideId}/offers`)
      .expect(200);
    const offeredDriverIds: string[] = offersRes.body.map(
      (o: { driverId: string }) => o.driverId,
    );
    expect(offeredDriverIds.length).toBeGreaterThan(0);

    // All offered drivers race to accept simultaneously.
    const responses = await Promise.all(
      offeredDriverIds.map((driverId) =>
        request(app.getHttpServer())
          .post(`/rides/${rideId}/accept`)
          .send({ driverId }),
      ),
    );

    const successResponses = responses.filter(
      (r) => r.status === 201 || r.status === 200,
    );
    const conflictResponses = responses.filter((r) => r.status === 409);

    expect(successResponses).toHaveLength(1);
    expect(conflictResponses).toHaveLength(offeredDriverIds.length - 1);

    const winnerId = successResponses[0].body.driverId;

    const finalRide = await request(app.getHttpServer())
      .get(`/rides/${rideId}`)
      .expect(200);
    expect(finalRide.body.status).toBe('ASSIGNED');
    expect(finalRide.body.assignedDriverId).toBe(winnerId);

    const finalOffers = await request(app.getHttpServer())
      .get(`/rides/${rideId}/offers`)
      .expect(200);
    const accepted = finalOffers.body.filter(
      (o: { status: string }) => o.status === 'ACCEPTED',
    );
    expect(accepted).toHaveLength(1);
    expect(accepted[0].driverId).toBe(winnerId);
  }, 30000);

  it('treats a duplicate accept from the winning driver as an idempotent no-op', async () => {
    const origin = randomOrigin();
    const riderId = await createRider();
    const driverId = await createAvailableDriver(`idem-${Math.random()}`, origin);

    const rideRes = await request(app.getHttpServer())
      .post('/rides')
      .send({ riderId, pickupLat: origin.lat, pickupLng: origin.lng })
      .expect(201);
    const rideId = rideRes.body.id;

    const [first, second] = await Promise.all([
      request(app.getHttpServer())
        .post(`/rides/${rideId}/accept`)
        .send({ driverId }),
      request(app.getHttpServer())
        .post(`/rides/${rideId}/accept`)
        .send({ driverId }),
    ]);

    expect([first.status, second.status]).toEqual(
      expect.arrayContaining([201]),
    );
    for (const res of [first, second]) {
      expect([200, 201]).toContain(res.status);
      expect(res.body.driverId).toBe(driverId);
    }

    const finalOffers = await request(app.getHttpServer())
      .get(`/rides/${rideId}/offers`)
      .expect(200);
    const accepted = finalOffers.body.filter(
      (o: { status: string }) => o.status === 'ACCEPTED',
    );
    expect(accepted).toHaveLength(1);
  }, 30000);

  it('rejects an accept from a driver who was never offered the ride', async () => {
    const origin = randomOrigin();
    const riderId = await createRider();
    await createAvailableDriver(`offered-${Math.random()}`, origin);
    const outsiderDriverId = await createAvailableDriver(`outsider-${Math.random()}`, origin);

    // Move the outsider far away so they are not part of the offer batch.
    await request(app.getHttpServer())
      .post(`/drivers/${outsiderDriverId}/location`)
      .send({ lat: origin.lat + 5, lng: origin.lng + 5 })
      .expect(201);

    const rideRes = await request(app.getHttpServer())
      .post('/rides')
      .send({ riderId, pickupLat: origin.lat, pickupLng: origin.lng })
      .expect(201);
    const rideId = rideRes.body.id;

    const res = await request(app.getHttpServer())
      .post(`/rides/${rideId}/accept`)
      .send({ driverId: outsiderDriverId });
    expect(res.status).toBe(409);
  }, 30000);
});

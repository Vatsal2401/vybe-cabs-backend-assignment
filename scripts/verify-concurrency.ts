/**
 * Runnable proof (assignment requirement #6) that when multiple drivers hit
 * "accept" on the same ride at once, exactly one assignment succeeds.
 *
 * Usage:
 *   npm run verify:concurrency
 *
 * Requires the API to be up and reachable (defaults to http://localhost:3000,
 * override with API_BASE_URL). Runs several rides, each with a batch of
 * drivers concurrently racing to accept (including a duplicate accept from
 * the eventual winner to also exercise idempotency), and asserts:
 *   - exactly one driver's accept call is treated as "the winner" per ride
 *   - every other concurrent accept call is rejected (409)
 *   - the ride's final persisted state agrees with Redis's decision
 *   - exactly one ride_offer row ends up ACCEPTED
 */
import axios from 'axios';

const BASE_URL = process.env.API_BASE_URL ?? 'http://localhost:3000';
const RIDES = parseInt(process.env.VERIFY_RIDES ?? '10', 10);
const DRIVERS_PER_RIDE = parseInt(process.env.VERIFY_DRIVERS ?? '5', 10);

const api = axios.create({ baseURL: BASE_URL, validateStatus: () => true });

const ORIGIN = { lat: 12.9716, lng: 77.5946 }; // Bengaluru, arbitrary fixed point
const jitter = (deg = 0.01) => (Math.random() - 0.5) * 2 * deg;

interface RunResult {
  rideId: string;
  ok: boolean;
  detail: string;
}

async function createRider(): Promise<string> {
  const res = await api.post('/riders', { name: `Rider-${Date.now()}-${Math.random().toString(36).slice(2)}` });
  if (res.status !== 201) throw new Error(`createRider failed: ${res.status} ${JSON.stringify(res.data)}`);
  return res.data.id;
}

async function createAvailableDriver(index: number, origin: { lat: number; lng: number }): Promise<string> {
  const res = await api.post('/drivers', { name: `Driver-${index}-${Math.random().toString(36).slice(2)}` });
  if (res.status !== 201) throw new Error(`createDriver failed: ${res.status} ${JSON.stringify(res.data)}`);
  const driverId = res.data.id;

  const lat = origin.lat + jitter(0.005);
  const lng = origin.lng + jitter(0.005);
  const locRes = await api.post(`/drivers/${driverId}/location`, { lat, lng });
  if (locRes.status !== 201 && locRes.status !== 200) {
    throw new Error(`updateLocation failed: ${locRes.status} ${JSON.stringify(locRes.data)}`);
  }

  const statusRes = await api.post(`/drivers/${driverId}/status`, { status: 'AVAILABLE' });
  if (statusRes.status !== 201 && statusRes.status !== 200) {
    throw new Error(`updateStatus failed: ${statusRes.status} ${JSON.stringify(statusRes.data)}`);
  }

  return driverId;
}

async function runOneRide(rideIndex: number): Promise<RunResult> {
  // Each ride gets its own randomized pickup cluster, not a deterministic
  // rideIndex-based offset - re-running this script repeatedly against a
  // long-lived dev stack must never let one run's leftover AVAILABLE drivers
  // land in another run's (or another ride's) search radius. A ~5-degree
  // spread (~500km, far beyond DRIVER_SEARCH_RADIUS_KM) makes collisions
  // between independent invocations negligible.
  const origin = { lat: ORIGIN.lat + (Math.random() - 0.5) * 10, lng: ORIGIN.lng + (Math.random() - 0.5) * 10 };
  const riderId = await createRider();
  const driverIds = await Promise.all(
    Array.from({ length: DRIVERS_PER_RIDE }, (_, i) => createAvailableDriver(rideIndex * 100 + i, origin)),
  );

  const rideRes = await api.post('/rides', {
    riderId,
    pickupLat: origin.lat,
    pickupLng: origin.lng,
  });
  if (rideRes.status !== 201) {
    return { rideId: '', ok: false, detail: `create ride failed: ${rideRes.status} ${JSON.stringify(rideRes.data)}` };
  }
  const rideId = rideRes.data.id;

  const offersRes = await api.get(`/rides/${rideId}/offers`);
  const offeredDriverIds: string[] = offersRes.data.map((o: { driverId: string }) => o.driverId);

  if (offeredDriverIds.length === 0) {
    return { rideId, ok: false, detail: 'no drivers were offered this ride - cannot test the race' };
  }

  // Fire every offered driver's accept concurrently, plus a duplicate call for
  // the first offered driver to also exercise idempotency under concurrency.
  const calls = [
    ...offeredDriverIds.map((driverId) => api.post(`/rides/${rideId}/accept`, { driverId })),
    api.post(`/rides/${rideId}/accept`, { driverId: offeredDriverIds[0] }),
  ];
  const responses = await Promise.all(calls);

  const successes = responses
    .map((r, i) => ({ r, driverId: i < offeredDriverIds.length ? offeredDriverIds[i] : offeredDriverIds[0] }))
    .filter(({ r }) => r.status === 200 || r.status === 201);

  const winners = new Set(successes.map((s) => s.driverId));
  if (winners.size !== 1) {
    return {
      rideId,
      ok: false,
      detail: `expected exactly 1 distinct winner, got ${winners.size}: ${JSON.stringify([...winners])}`,
    };
  }
  const winnerId = [...winners][0];

  const conflicts = responses.filter((r) => r.status === 409);
  const expectedConflicts = calls.length - successes.length;
  if (conflicts.length !== expectedConflicts) {
    return {
      rideId,
      ok: false,
      detail: `expected ${expectedConflicts} conflicting responses, got ${conflicts.length}`,
    };
  }

  const finalRide = await api.get(`/rides/${rideId}`);
  if (finalRide.data.status !== 'ASSIGNED' || finalRide.data.assignedDriverId !== winnerId) {
    return {
      rideId,
      ok: false,
      detail: `final ride state mismatch: ${JSON.stringify(finalRide.data)} (expected ASSIGNED to ${winnerId})`,
    };
  }

  const finalOffers = await api.get(`/rides/${rideId}/offers`);
  const acceptedRows = finalOffers.data.filter((o: { status: string }) => o.status === 'ACCEPTED');
  if (acceptedRows.length !== 1 || acceptedRows[0].driverId !== winnerId) {
    return {
      rideId,
      ok: false,
      detail: `expected exactly 1 ACCEPTED ride_offer for ${winnerId}, got ${JSON.stringify(acceptedRows)}`,
    };
  }

  return { rideId, ok: true, detail: `winner=${winnerId}, ${offeredDriverIds.length} drivers raced, 1 duplicate call` };
}

async function main() {
  console.log(`Verifying concurrency guarantee against ${BASE_URL}`);
  console.log(`Running ${RIDES} ride(s), ${DRIVERS_PER_RIDE} drivers racing per ride...\n`);

  const results = await Promise.all(Array.from({ length: RIDES }, (_, i) => runOneRide(i)));

  let passed = 0;
  for (const r of results) {
    const label = r.ok ? 'PASS' : 'FAIL';
    console.log(`[${label}] ride=${r.rideId || '(none)'} - ${r.detail}`);
    if (r.ok) passed++;
  }

  console.log(`\n${passed}/${results.length} rides passed the concurrent-accept race test.`);
  if (passed !== results.length) {
    console.error('CONCURRENCY VERIFICATION FAILED');
    process.exit(1);
  }
  console.log('CONCURRENCY VERIFICATION PASSED - exactly one driver was assigned per ride, every time.');
}

main().catch((err) => {
  console.error('verify-concurrency crashed:', err);
  process.exit(1);
});

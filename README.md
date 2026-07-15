# Vybe Cabs — Real-Time Driver Allocation System

A backend service that simulates the core ride-hailing matching workflow: a rider
requests a ride, the system finds nearby available drivers via Redis GEO, notifies
several of them at once, and guarantees **exactly one** driver is ever assigned —
even when multiple drivers try to accept at the same instant.

Stack: **NestJS (TypeScript) + PostgreSQL + Redis** (GEO, Lua scripting, BullMQ).

---

## Quickstart

```bash
# 1. Start Postgres + Redis
docker compose up -d

# 2. Install dependencies
npm install

# 3. Configure env (defaults already match docker-compose)
cp .env.example .env

# 4. Run the app (creates the schema automatically on boot — see "Schema" below)
npm run start:dev

# 5. Prove the concurrency guarantee
npm run verify:concurrency

# 6. Or run it as a Jest e2e suite
npm run test:e2e
```

The API listens on `http://localhost:3000`. The WebSocket driver-notification
gateway is on the same port, namespace `/drivers`.

---

## Architecture overview

```mermaid
sequenceDiagram
    participant Rider
    participant API as RidesService (REST)
    participant Redis
    participant Queue as BullMQ (ride-timeout)
    participant WS as Socket.IO Gateway
    participant Driver as Driver(s)
    participant DB as PostgreSQL

    Rider->>API: POST /rides {pickup}
    API->>DB: INSERT ride (REQUESTED)
    API->>Redis: GEOSEARCH drivers:geo (nearest available)
    API->>DB: INSERT ride_offers (OFFERED) for top-K drivers
    API->>Redis: HSET ride:{id} status=SEARCHING attempt=1
    API->>Redis: SADD ride:{id}:offered <driverIds>
    API->>Queue: enqueue ride-timeout job (delay = T)
    API->>WS: emit ride:offer to each offered driver
    WS-->>Driver: ride:offer push

    par concurrent accepts
        Driver->>API: POST /rides/:id/accept {driverId}
        Driver->>API: POST /rides/:id/accept {driverId}
    end
    API->>Redis: EVAL accept-ride.lua (atomic CAS)
    Redis-->>API: WON (first caller only) / LOST / CLOSED / NOT_OFFERED
    API->>DB: persist ASSIGNED + ride_offers outcome (transaction)
    API->>Queue: remove pending timeout job
    API->>WS: emit ride:assigned to rider + all offered drivers

    Note over Queue,Redis: If nobody accepts in time
    Queue->>Redis: EVAL begin-expiry.lua (CAS out of SEARCHING)
    Queue->>API: handleTimeout(rideId, attempt)
    API->>API: search next batch (exclude previously-offered) or finalize TIMEOUT
```

Text version, if diagrams don't render in your viewer:

```
Rider → POST /rides
      → RidesService: create ride (REQUESTED)
      → GeoSearchService: Redis GEOSEARCH for nearest AVAILABLE drivers
      → persist ride_offers (OFFERED), ride → SEARCHING
      → Redis: ride:{id} hash {status, winner, attempt} + ride:{id}:offered set
      → BullMQ: schedule ride-timeout job (delay = RIDE_ACCEPT_TIMEOUT_MS)
      → Socket.IO: push "ride:offer" to each offered driver

Driver(s) → POST /rides/:id/accept  (fired concurrently by N drivers)
          → accept-ride.lua (single atomic EVAL): only the first caller whose
            driverId is in ride:{id}:offered wins; flips status → ASSIGNED and
            removes them from drivers:available in the same atomic op
          → winner: persist to Postgres, cancel timeout job, push "ride:assigned"
          → everyone else: 409 Conflict

(no acceptance before timeout) → BullMQ worker fires
          → begin-expiry.lua atomically claims the ride out of SEARCHING
          → expire this attempt's offers, search next batch (excluding
            previously-offered drivers) or finalize as TIMEOUT
```

---

## Why Redis GEO + a single Lua script is the whole concurrency story

**Geo search.** Driver locations live in a Redis geoset (`drivers:geo`, via
`GEOADD`); `POST /drivers/:id/location` updates it directly, so a driver's
position between searches is always current. `GEOSEARCH ... BYRADIUS ... ASC`
returns nearest-first candidates, filtered against a `drivers:available` set
(Redis has no built-in attribute filtering on GEO).

**Ride state = one Redis hash per ride.** `ride:{id}` has fields
`status | winner | attempt` — one `HGET`/`HSET` round trip, not several scattered
keys.

**The accept race.** `src/redis/scripts/accept-ride.lua` is executed via a single
`EVAL` with `KEYS = [ride:{id}, drivers:available, ride:{id}:offered]`. Redis runs
Lua scripts atomically — no other client's command can interleave mid-script — so
the entire "is this ride still open, was this driver actually offered it, are
they still available, if so assign it to them and remove them from the pool" logic
is one indivisible operation. Whichever of N concurrent `accept` calls reaches
Redis first is the only one that can observe `status == 'SEARCHING'`; every other
caller (whether racing on the same ride or a different ride the same driver was
also offered) sees an already-decided state and loses. **No external distributed
lock is used or needed — the script itself is the lock.**

Eligibility is anchored to membership in `ride:{id}:offered` (repopulated on every
offer/retry cycle), not merely to a numeric attempt match — a bare attempt-number
check would let *any* globally-available driver accept a ride they were never
actually offered, simply by guessing the current attempt number.

**Idempotency.** A duplicate/retried accept from the *same* driver who already
won returns `ALREADY_WINNER` (a distinguishable success, not an error or a second
assignment) — the Lua script recognizes them as the recorded `winner` and skips
straight to that response. The Postgres write only ever happens once, on the
single call that got `WON`; every retry short-circuits before touching the
database.

**Timeout vs. late accept.** The BullMQ timeout job and the accept endpoint both
gate on the *same* Redis hash. The timeout job first runs
`src/redis/scripts/begin-expiry.lua`, an atomic CAS that flips `status` out of
`SEARCHING` into a transient `EXPIRING` state — closing the window during which
the retry logic computes the next batch (or the final `TIMEOUT` outcome) so no
accept can land mid-computation. Whichever of "driver accepts" vs "timeout fires"
reaches Redis first wins outright; the loser observes a non-`SEARCHING` status (or
finds themselves no longer in the current `ride:{id}:offered` set after a retry
moves on) and is rejected — deterministic, not racy.

---

## Ride lifecycle states

| Status | Meaning |
|---|---|
| `REQUESTED` | Ride row created, before the first driver search runs |
| `SEARCHING` | Offer batch sent to Redis/drivers, waiting for an accept |
| `ASSIGNED` | A driver accepted; terminal (happy path) |
| `TIMEOUT` | Ran out of retry attempts (`RIDE_MAX_ATTEMPTS`) with no acceptance; terminal |
| `NO_DRIVERS_AVAILABLE` | A search attempt found zero eligible candidates; terminal |
| `CANCELLED` | Reserved for future rider/driver cancellation flow (not wired to an endpoint in this scope) |
| `COMPLETED` | Reserved for post-assignment ride completion (out of scope for this assignment) |

`ride_offers.status`: `OFFERED → ACCEPTED` (the winner) `| REJECTED` (driver
explicitly declined) `| EXPIRED` (lost the race or the attempt timed out) — this
table is also the "simulated notification log" / audit trail required by the
assignment, queryable via `GET /rides/:id/offers`.

Internal Redis-only state, never exposed to clients: `EXPIRING` — a transient
guard on the `ride:{id}` hash during retry/timeout processing (see above).

---

## Notification design

The assignment allows WebSockets, SSE, polling, or a simulated log — the
concurrency guarantee doesn't depend on the choice. This project uses **both**:

1. **Simulated notification log** (`ride_offers` table, `GET /rides/:id/offers`)
   — the required, always-available mechanism. Anyone (a test script, curl, a
   future driver app) can discover what a ride offered and to whom without any
   real-time transport.
2. **Socket.IO gateway** (`src/rides/rides.gateway.ts`, namespace `/drivers`) —
   pushes `ride:offer` / `ride:assigned` / `ride:expired` events to connected
   driver clients for a realistic demo. Purely additive: the accept endpoint's
   correctness is identical whether or not any socket is connected.

---

## API reference

Base URL: `http://localhost:3000`

### Riders / Drivers

```bash
# Create a rider
curl -X POST localhost:3000/riders -H 'Content-Type: application/json' \
  -d '{"name": "Asha"}'

# Create a driver
curl -X POST localhost:3000/drivers -H 'Content-Type: application/json' \
  -d '{"name": "Ravi", "vehicleType": "sedan"}'

# Update a driver's live location (Redis GEOADD)
curl -X POST localhost:3000/drivers/<driverId>/location -H 'Content-Type: application/json' \
  -d '{"lat": 12.9716, "lng": 77.5946}'

# Go online/available (or OFFLINE / BUSY)
curl -X POST localhost:3000/drivers/<driverId>/status -H 'Content-Type: application/json' \
  -d '{"status": "AVAILABLE"}'
```

### Rides

```bash
# Request a ride — triggers geo search + offer batch + timeout scheduling
curl -X POST localhost:3000/rides -H 'Content-Type: application/json' \
  -d '{"riderId": "<riderId>", "pickupLat": 12.9716, "pickupLng": 77.5946}'

# Check ride state
curl localhost:3000/rides/<rideId>

# See who was offered this ride (the notification log)
curl localhost:3000/rides/<rideId>/offers

# A driver accepts — the concurrency-critical endpoint
curl -X POST localhost:3000/rides/<rideId>/accept -H 'Content-Type: application/json' \
  -d '{"driverId": "<driverId>"}'
# -> 201 {"accepted":true,...} for the winner
# -> 409 Conflict for every other concurrent caller

# A driver explicitly declines
curl -X POST localhost:3000/rides/<rideId>/reject -H 'Content-Type: application/json' \
  -d '{"driverId": "<driverId>"}'
```

A ready-to-import collection is at [`postman_collection.json`](./postman_collection.json).

---

## Proving the concurrency guarantee (assignment requirement #6)

```bash
npm run verify:concurrency
```

`scripts/verify-concurrency.ts` spins up several rides, each with a batch of
drivers clustered at the same point, and fires every offered driver's `accept`
call **concurrently** (plus a duplicate call from the eventual winner, to also
exercise idempotency). It asserts, per ride:

- exactly one distinct driver ends up "accepted"
- every other concurrent call gets `409 Conflict`
- the ride's final Postgres state (`ASSIGNED`, `assignedDriverId`) agrees with
  who actually won
- exactly one `ride_offers` row is `ACCEPTED`

Tune it with env vars: `VERIFY_RIDES` (default 10), `VERIFY_DRIVERS` (default 5),
`API_BASE_URL` (default `http://localhost:3000`).

The same scenario is also codified as a Jest e2e suite (`npm run test:e2e`,
see `test/rides.e2e-spec.ts`), which additionally covers the idempotent-replay
case and rejecting an accept from a driver who was never offered the ride.

---

## Configuration

All tunables are env vars (see `.env.example`):

| Var | Default | Meaning |
|---|---|---|
| `DRIVER_OFFER_BATCH_SIZE` | `3` | Drivers notified per search attempt |
| `DRIVER_SEARCH_RADIUS_KM` | `5` | GEOSEARCH radius |
| `RIDE_ACCEPT_TIMEOUT_MS` | `15000` | How long an offer batch stays open before retrying |
| `RIDE_MAX_ATTEMPTS` | `3` | Retry cycles before a ride is marked `TIMEOUT` |

## Schema

Entities are defined with TypeORM decorators (`src/**/entities/*.entity.ts`) and
the schema is created via `synchronize: true` against a fresh docker-compose
Postgres instance — chosen for this project's scope to avoid maintaining a
separate migrations directory by hand. A production deployment would swap this
for versioned TypeORM migrations.

## Known scope trade-offs

- **Postgres write after the Redis CAS wins** happens in a transaction but isn't
  wrapped in an outbox/retry pattern. If that write fails, no other driver can
  still win the ride (Redis already decided), but the durable read-model could
  lag — an acceptable, documented gap for this project's scope, called out
  explicitly per the assignment's instruction to explain design choices rather
  than hide them.
- **Timeout scheduling** uses BullMQ (Redis-backed delayed jobs) rather than an
  in-process timer, so retry/timeout survives an app restart and is safe if you
  ever run multiple instances of the API.
- `CANCELLED` / `COMPLETED` ride states exist in the enum for completeness but
  aren't wired to endpoints — out of scope for the driver-allocation workflow
  this assignment targets.

<img width="1637" height="362" alt="image" src="https://github.com/user-attachments/assets/1cdcd77f-aa72-4255-9f26-56e0258e1925" />

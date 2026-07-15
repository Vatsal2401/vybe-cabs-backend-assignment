-- Atomically decide whether the calling driver wins a ride.
-- KEYS[1] = ride:{id} hash              (fields: status, winner, attempt)
-- KEYS[2] = drivers:available set       (global pool of currently-available drivers)
-- KEYS[3] = ride:{id}:offered set       (drivers eligible to accept THIS attempt)
-- ARGV[1] = driverId
--
-- Eligibility is anchored to membership in the per-ride "offered" set for the
-- current attempt (repopulated on every offer/re-offer cycle), not merely to an
-- attempt-number match — a numeric match alone would let any globally-available
-- driver accept a ride they were never actually offered, just by guessing the
-- current attempt number. Redis executes this whole script without interleaving
-- other clients, so this check-and-set is the entire concurrency guarantee:
-- whichever accept call reaches Redis first is the only one that can observe
-- status == 'SEARCHING' and flip it to 'ASSIGNED' in the same op that removes
-- the driver from the availability set.

local status = redis.call('HGET', KEYS[1], 'status')
local winner = redis.call('HGET', KEYS[1], 'winner')
local attempt = redis.call('HGET', KEYS[1], 'attempt')

if status == 'ASSIGNED' then
  if winner == ARGV[1] then
    return { 'ALREADY_WINNER', winner, attempt }
  end
  return { 'LOST', winner, attempt }
end

if status ~= 'SEARCHING' then
  -- TIMEOUT / NO_DRIVERS_AVAILABLE / CANCELLED / EXPIRING: not open for acceptance
  return { 'CLOSED', status, attempt }
end

local wasOffered = redis.call('SISMEMBER', KEYS[3], ARGV[1])
if wasOffered == 0 then
  -- Either never offered this ride, or offered in a since-superseded attempt.
  return { 'NOT_OFFERED', status, attempt }
end

local isAvailable = redis.call('SISMEMBER', KEYS[2], ARGV[1])
if isAvailable == 0 then
  return { 'UNAVAILABLE', status, attempt }
end

redis.call('HSET', KEYS[1], 'status', 'ASSIGNED', 'winner', ARGV[1])
redis.call('SREM', KEYS[2], ARGV[1])

return { 'WON', ARGV[1], attempt }

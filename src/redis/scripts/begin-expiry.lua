-- Atomically claims a ride's timeout job for processing by flipping status out of
-- SEARCHING into a transient 'EXPIRING' state, so any accept call that arrives
-- while the retry/timeout job is computing the next batch of offers (or the final
-- TIMEOUT outcome) is rejected as CLOSED rather than racing the write-back below.
--
-- KEYS[1] = ride:{id} hash
-- ARGV[1] = attempt this timeout job was scheduled for

local status = redis.call('HGET', KEYS[1], 'status')
local currentAttempt = redis.call('HGET', KEYS[1], 'attempt')

if status ~= 'SEARCHING' then
  return { 'NOOP', status, currentAttempt }
end

if currentAttempt ~= ARGV[1] then
  -- Ride already moved on (e.g. an earlier duplicate/stale job) - nothing to do.
  return { 'NOOP', status, currentAttempt }
end

redis.call('HSET', KEYS[1], 'status', 'EXPIRING')

return { 'CLAIMED', status, currentAttempt }

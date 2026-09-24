function logKey(userId, resource) {
  return `rl:sliding:${userId}:${resource}`;
}

async function checkNaive(redis, { userId, resource, max, windowMs }) {
  const key = logKey(userId, resource);
  const now = Date.now();
  const windowStart = now - windowMs;
  const member = `${now}-${Math.random()}`; // unique even if two requests share a millisecond

  await redis.zremrangebyscore(key, 0, windowStart);
  const count = await redis.zcard(key);

  if (count >= max) {
    const oldest = await redis.zrange(key, 0, 0, 'WITHSCORES');
    const oldestTimestamp = oldest.length ? parseInt(oldest[1], 10) : now;
    const retryAfterMs = Math.max(oldestTimestamp + windowMs - now, 0);
    return { allowed: false, remaining: 0, retryAfterMs };
  }

  await redis.zadd(key, now, member);
  await redis.pexpire(key, windowMs);

  return { allowed: true, remaining: Math.max(max - count - 1, 0), retryAfterMs: 0 };
}

const ATOMIC_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local max = tonumber(ARGV[3])
local member = ARGV[4]

local windowStart = now - windowMs
redis.call('ZREMRANGEBYSCORE', key, 0, windowStart)

local count = redis.call('ZCARD', key)

if count >= max then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  local retryAfter = 0
  if #oldest > 0 then
    retryAfter = tonumber(oldest[2]) + windowMs - now
    if retryAfter < 0 then retryAfter = 0 end
  end
  return {0, count, retryAfter}
end

redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, windowMs)

return {1, count + 1, 0}
`;

async function checkAtomic(redis, { userId, resource, max, windowMs }) {
  const key = logKey(userId, resource);
  const now = Date.now();
  const member = `${now}-${Math.random()}`;

  const [allowedFlag, count, retryAfter] = await redis.eval(
    ATOMIC_SCRIPT,
    1,
    key,
    now,
    windowMs,
    max,
    member
  );

  return {
    allowed: allowedFlag === 1,
    remaining: Math.max(max - count, 0),
    retryAfterMs: allowedFlag === 1 ? 0 : retryAfter,
  };
}

module.exports = { checkNaive, checkAtomic, logKey };
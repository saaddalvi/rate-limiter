function bucketKey(userId, resource) {
  return `rl:bucket:${userId}:${resource}`;
}

/**
 * capacity: max tokens the bucket can hold (= max burst size)
 * refillPerSec: tokens added per second
 */
async function checkNaive(redis, { userId, resource, capacity, refillPerSec }) {
  const key = bucketKey(userId, resource);
  const now = Date.now();

  const raw = await redis.hgetall(key); // { tokens: '...', lastRefill: '...' } or {}

  let tokens = raw.tokens !== undefined ? parseFloat(raw.tokens) : capacity;
  let lastRefill = raw.lastRefill !== undefined ? parseInt(raw.lastRefill, 10) : now;

  const elapsedMs = Math.max(now - lastRefill, 0);
  const refilled = elapsedMs * (refillPerSec / 1000);
  tokens = Math.min(capacity, tokens + refilled);

  if (tokens < 1) {
    const msUntilNextToken = (1 - tokens) / (refillPerSec / 1000);
    return { allowed: false, remaining: 0, retryAfterMs: Math.ceil(msUntilNextToken) };
  }

  tokens -= 1;

  await redis.hset(key, 'tokens', tokens, 'lastRefill', now);
  await redis.pexpire(key, Math.ceil((capacity / refillPerSec) * 1000) + 1000); // self-clean if idle

  return { allowed: true, remaining: Math.floor(tokens), retryAfterMs: 0 };
}


const ATOMIC_SCRIPT = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local capacity = tonumber(ARGV[2])
local refillPerSec = tonumber(ARGV[3])

local data = redis.call('HMGET', key, 'tokens', 'lastRefill')
local tokens = tonumber(data[1])
local lastRefill = tonumber(data[2])

if tokens == nil then
  tokens = capacity
  lastRefill = now
end

local elapsedMs = math.max(now - lastRefill, 0)
local refilled = elapsedMs * (refillPerSec / 1000)
tokens = math.min(capacity, tokens + refilled)

if tokens < 1 then
  local msUntilNextToken = (1 - tokens) / (refillPerSec / 1000)
  return {0, tokens, math.ceil(msUntilNextToken)}
end

tokens = tokens - 1

redis.call('HSET', key, 'tokens', tokens, 'lastRefill', now)
local ttlMs = math.ceil((capacity / refillPerSec) * 1000) + 1000
redis.call('PEXPIRE', key, ttlMs)

return {1, tokens, 0}
`;

async function checkAtomic(redis, { userId, resource, capacity, refillPerSec }) {
  const key = bucketKey(userId, resource);
  const now = Date.now();

  const [allowedFlag, tokens, retryAfter] = await redis.eval(
    ATOMIC_SCRIPT,
    1,
    key,
    now,
    capacity,
    refillPerSec
  );

  return {
    allowed: allowedFlag === 1,
    remaining: Math.floor(parseFloat(tokens)),
    retryAfterMs: allowedFlag === 1 ? 0 : Math.ceil(parseFloat(retryAfter)),
  };
}

module.exports = { checkNaive, checkAtomic, bucketKey };

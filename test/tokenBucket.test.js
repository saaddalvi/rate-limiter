const { test, after } = require('node:test');
const assert = require('node:assert');
const redis = require('../src/redisClient');
const { checkNaive, checkAtomic } = require('../src/algorithms/tokenBucket');

function freshUser(label) {
  return `test-${label}-${Date.now()}-${Math.random()}`;
}

test('checkAtomic: allows up to capacity, then rejects', async () => {
  const userId = freshUser('atomic-boundary');
  const opts = { userId, resource: 'test', capacity: 3, refillPerSec: 0.1 }; // slow refill, won't interfere

  const r1 = await checkAtomic(redis, opts);
  const r2 = await checkAtomic(redis, opts);
  const r3 = await checkAtomic(redis, opts);
  const r4 = await checkAtomic(redis, opts);

  assert.strictEqual(r1.allowed, true);
  assert.strictEqual(r2.allowed, true);
  assert.strictEqual(r3.allowed, true);
  assert.strictEqual(r4.allowed, false);
});

test('checkAtomic: refills over time', async () => {
  const userId = freshUser('atomic-refill');
  const opts = { userId, resource: 'test', capacity: 1, refillPerSec: 2 }; // 1 token every 500ms

  const r1 = await checkAtomic(redis, opts);
  assert.strictEqual(r1.allowed, true);

  const r2 = await checkAtomic(redis, opts);
  assert.strictEqual(r2.allowed, false, 'bucket should be empty immediately after draining it');

  await new Promise((resolve) => setTimeout(resolve, 600)); // wait slightly over 1 refill interval

  const r3 = await checkAtomic(redis, opts);
  assert.strictEqual(r3.allowed, true, 'should have refilled at least 1 token after 600ms at 2/sec');
});

test('checkAtomic: bucket does not exceed capacity even after a long idle period', async () => {
  // Confirms the Math.min(capacity, ...) cap -- a user idle for a long time
  // shouldn't accumulate unlimited tokens.
  const userId = freshUser('atomic-cap');
  const opts = { userId, resource: 'test', capacity: 2, refillPerSec: 100 }; // fast refill

  await checkAtomic(redis, opts); // creates the bucket, uses 1 token
  await new Promise((resolve) => setTimeout(resolve, 200)); // plenty of time to "overfill" if uncapped

  const r1 = await checkAtomic(redis, opts);
  const r2 = await checkAtomic(redis, opts);
  const r3 = await checkAtomic(redis, opts);

  assert.strictEqual(r1.allowed, true);
  assert.strictEqual(r2.allowed, true);
  assert.strictEqual(r3.allowed, false, 'capacity is 2 -- a 3rd immediate request should be rejected even after a long idle refill');
});

test('checkNaive: same boundary behavior under sequential calls', async () => {
  const userId = freshUser('naive-boundary');
  const opts = { userId, resource: 'test', capacity: 2, refillPerSec: 0.1 };

  const r1 = await checkNaive(redis, opts);
  const r2 = await checkNaive(redis, opts);
  const r3 = await checkNaive(redis, opts);

  assert.strictEqual(r1.allowed, true);
  assert.strictEqual(r2.allowed, true);
  assert.strictEqual(r3.allowed, false);
});

after(() => redis.quit());

const { test, after } = require('node:test');
const assert = require('node:assert');
const redis = require('../src/redisClient');
const { checkNaive, checkAtomic } = require('../src/algorithms/fixedWindow');

function freshUser(label) {
  return `test-${label}-${Date.now()}-${Math.random()}`;
}

test('checkAtomic: allows up to max, then rejects', async () => {
  const userId = freshUser('atomic-boundary');
  const opts = { userId, resource: 'test', max: 3, windowMs: 5000 };

  const r1 = await checkAtomic(redis, opts);
  const r2 = await checkAtomic(redis, opts);
  const r3 = await checkAtomic(redis, opts);
  const r4 = await checkAtomic(redis, opts);

  assert.strictEqual(r1.allowed, true);
  assert.strictEqual(r2.allowed, true);
  assert.strictEqual(r3.allowed, true);
  assert.strictEqual(r4.allowed, false, 'the 4th request should be rejected when max=3');
});

test('checkAtomic: remaining counts down correctly', async () => {
  const userId = freshUser('atomic-remaining');
  const opts = { userId, resource: 'test', max: 3, windowMs: 5000 };

  const r1 = await checkAtomic(redis, opts);
  const r2 = await checkAtomic(redis, opts);
  const r3 = await checkAtomic(redis, opts);

  assert.strictEqual(r1.remaining, 2);
  assert.strictEqual(r2.remaining, 1);
  assert.strictEqual(r3.remaining, 0);
});

test('checkAtomic: rejected requests report a positive retryAfterMs', async () => {
  const userId = freshUser('atomic-retry');
  const opts = { userId, resource: 'test', max: 1, windowMs: 5000 };

  await checkAtomic(redis, opts); // consume the only slot
  const rejected = await checkAtomic(redis, opts);

  assert.strictEqual(rejected.allowed, false);
  assert.ok(rejected.retryAfterMs > 0, 'retryAfterMs should be positive when rejected');
  assert.ok(rejected.retryAfterMs <= 5000, 'retryAfterMs should not exceed the window size');
});

test('checkNaive: same boundary behavior under sequential (non-concurrent) calls', async () => {
  // Naive mode is only racy under CONCURRENT load (see benchmark.js) --
  // under sequential calls like this, it should behave identically to atomic.
  const userId = freshUser('naive-boundary');
  const opts = { userId, resource: 'test', max: 2, windowMs: 5000 };

  const r1 = await checkNaive(redis, opts);
  const r2 = await checkNaive(redis, opts);
  const r3 = await checkNaive(redis, opts);

  assert.strictEqual(r1.allowed, true);
  assert.strictEqual(r2.allowed, true);
  assert.strictEqual(r3.allowed, false);
});

test('different users have independent limits', async () => {
  const opts = { resource: 'test', max: 1, windowMs: 5000 };
  const alice = { ...opts, userId: freshUser('alice') };
  const bob = { ...opts, userId: freshUser('bob') };

  const aliceResult = await checkAtomic(redis, alice);
  const bobResult = await checkAtomic(redis, bob);

  assert.strictEqual(aliceResult.allowed, true, "alice's first request should be allowed");
  assert.strictEqual(bobResult.allowed, true, "bob's first request should be allowed independently");
});

after(() => redis.quit());

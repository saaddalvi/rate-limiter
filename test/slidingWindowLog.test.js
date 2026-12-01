const { test, after } = require('node:test');
const assert = require('node:assert');
const redis = require('../src/redisClient');
const { checkNaive, checkAtomic } = require('../src/algorithms/slidingWindowLog');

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
  assert.strictEqual(r4.allowed, false);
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

test('checkAtomic: window actually slides (not fixed-slice)', async () => {
  // This is the behavior that distinguishes sliding window log from fixed
  // window: an old entry should age out of the trailing window on its own,
  // independent of any wall-clock "slice" boundary.
  const userId = freshUser('atomic-slide');
  const opts = { userId, resource: 'test', max: 1, windowMs: 1000 }; // 1s window

  const r1 = await checkAtomic(redis, opts);
  assert.strictEqual(r1.allowed, true);

  const r2 = await checkAtomic(redis, opts);
  assert.strictEqual(r2.allowed, false, 'should be rejected -- only 1s window, still within it');

  await new Promise((resolve) => setTimeout(resolve, 1100)); // wait out the window

  const r3 = await checkAtomic(redis, opts);
  assert.strictEqual(r3.allowed, true, 'should be allowed again once the old entry has aged out');
});

test('checkNaive: same boundary behavior under sequential calls', async () => {
  const userId = freshUser('naive-boundary');
  const opts = { userId, resource: 'test', max: 2, windowMs: 5000 };

  const r1 = await checkNaive(redis, opts);
  const r2 = await checkNaive(redis, opts);
  const r3 = await checkNaive(redis, opts);

  assert.strictEqual(r1.allowed, true);
  assert.strictEqual(r2.allowed, true);
  assert.strictEqual(r3.allowed, false);
});

after(() => redis.quit());

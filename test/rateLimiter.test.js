const { test, before, after } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const redis = require('../src/redisClient');
const { rateLimiter } = require('../src/middleware/rateLimiter');

// Unique per run, so counters left in Redis by an earlier run don't interfere.
const run = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
// Slow refill: nothing comes back while a test is running.
const limit = { algorithm: 'token-bucket', capacity: 2, refillPerSec: 0.01 };

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.use(express.json());
  const ok = (req, res) => res.json({ ok: true });

  app.get(`/params-${run}`, rateLimiter(limit), ok);
  app.get(`/items-${run}/:id`, rateLimiter(limit), ok);
  app.get(`/forwarded-${run}`, rateLimiter(limit), ok);
  app.get(`/keyed-${run}`, rateLimiter({ ...limit, keyBy: (req) => req.get('x-test-user') }), ok);
  app.post('/check', rateLimiter({ ...limit, trustRequest: true }), ok);

  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  server.close();
  await redis.quit();
});

async function get(path, headers) {
  const res = await fetch(`${baseUrl}${path}`, { headers });
  return res.status;
}

async function check(body) {
  const res = await fetch(`${baseUrl}/check`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.status;
}

test('route limit: request parameters cannot get a fresh quota', async () => {
  const path = `/params-${run}`;
  assert.strictEqual(await get(path), 200);
  assert.strictEqual(await get(path), 200);

  for (const query of ['', '?user_id=other', '?resource=other', '?algorithm=fixed-window']) {
    assert.strictEqual(await get(path + query), 429, `bypassed with "${query}"`);
  }
});

test('route limit: path parameters and letter case share one quota', async () => {
  assert.strictEqual(await get(`/items-${run}/1`), 200);
  assert.strictEqual(await get(`/items-${run}/2`), 200);
  assert.strictEqual(await get(`/items-${run}/3`), 429);
  assert.strictEqual(await get(`/ITEMS-${run}/4`), 429);
});

test('route limit: X-Forwarded-For is ignored unless a proxy is trusted', async () => {
  const path = `/forwarded-${run}`;
  assert.strictEqual(await get(path, { 'x-forwarded-for': '203.0.113.1' }), 200);
  assert.strictEqual(await get(path, { 'x-forwarded-for': '203.0.113.2' }), 200);
  assert.strictEqual(await get(path, { 'x-forwarded-for': '203.0.113.3' }), 429);
});

test('route limit: keyBy separates clients', async () => {
  const path = `/keyed-${run}`;
  const alice = { 'x-test-user': 'alice' };
  assert.strictEqual(await get(path, alice), 200);
  assert.strictEqual(await get(path, alice), 200);
  assert.strictEqual(await get(path, alice), 429);
  assert.strictEqual(await get(path, { 'x-test-user': 'bob' }), 200);
  assert.strictEqual(await get(path), 400, 'a request with no identity should be rejected');
});

test('/check: trusted callers choose user_id and resource', async () => {
  const body = { user_id: `user-${run}`, resource: 'a' };
  assert.strictEqual(await check(body), 200);
  assert.strictEqual(await check(body), 200);
  assert.strictEqual(await check(body), 429);
  assert.strictEqual(await check({ ...body, resource: 'b' }), 200);
});

test('/check: cannot consume a route limit', async () => {
  // Same user and resource names that the route limiter stores internally.
  const body = { user_id: '127.0.0.1', resource: `/check-isolation-${run}` };
  await check(body);
  await check(body);

  const keys = await redis.keys(`rl:*check-isolation-${run}*`);
  assert.deepStrictEqual(keys, [`rl:bucket:127.0.0.1:check:/check-isolation-${run}`]);
});

test('/check: rejects bad input', async () => {
  assert.strictEqual(await check({}), 400);
  assert.strictEqual(await check({ user_id: { nested: true } }), 400);
  assert.strictEqual(await check({ user_id: 'x', resource: ['a'] }), 400);
  assert.strictEqual(await check({ user_id: 'x', algorithm: 'toString' }), 400);
});

const express = require('express');
const config = require('./config');
const redis = require('./redisClient');
const fixedWindow = require('./algorithms/fixedWindow');
const slidingWindowLog = require('./algorithms/slidingWindowLog');
const tokenBucket = require('./algorithms/tokenBucket');

const app = express();
app.use(express.json());

const NAIVE_MODE = process.env.NAIVE_MODE !== 'false';

// Each algorithm gets its own limit shape -- counters use max/windowMs,
// token bucket uses capacity/refillPerSec. Roughly equivalent generosity:
// 10 requests per 10s ≈ capacity 10, refilling 1/sec.
const ALGORITHM_CONFIG = {
  'fixed-window': { impl: fixedWindow, opts: { max: 10, windowMs: 10_000 } },
  'sliding-window-log': { impl: slidingWindowLog, opts: { max: 10, windowMs: 10_000 } },
  'token-bucket': { impl: tokenBucket, opts: { capacity: 10, refillPerSec: 1 } },
};

app.post('/check', async (req, res) => {
  const { user_id, resource = 'default', algorithm = 'fixed-window' } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });

  const entry = ALGORITHM_CONFIG[algorithm];
  if (!entry) return res.status(400).json({ error: `unknown algorithm: ${algorithm}` });

  const check = NAIVE_MODE ? entry.impl.checkNaive : entry.impl.checkAtomic;
  const result = await check(redis, { userId: user_id, resource, ...entry.opts });

  if (!result.allowed) {
    return res.status(429).json({ allowed: false, retry_after: result.retryAfterMs });
  }
  res.json({ allowed: true, remaining: result.remaining, retry_after: 0 });
});

app.listen(config.port, () => console.log(`listening on http://localhost:${config.port}`));
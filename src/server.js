const express = require('express');
const config = require('./config');
const redis = require('./redisClient');
const { rateLimiter } = require('./middleware/rateLimiter');

const app = express();
// Number of reverse proxies in front of the app. Controls whether req.ip comes
// from X-Forwarded-For; leave at 0 when clients connect directly.
app.set('trust proxy', config.trustProxy);
// Shows which instance answered when several run behind a load balancer.
app.use((req, res, next) => {
  res.set('X-Instance-Id', config.instanceId);
  next();
});
app.use(express.json());
app.use(express.static('dashboard/dist'));

app.get('/stats', async (req, res) => {
  const algorithms = ['fixed-window', 'sliding-window-log', 'token-bucket'];
  const stats = {};

  for (const algo of algorithms) {
    const data = await redis.hgetall(`stats:${algo}`);
    stats[algo] = {
      allowed: parseInt(data.allowed || '0', 10),
      blocked: parseInt(data.blocked || '0', 10),
    };
  }

  const totalData = await redis.hgetall('stats:total');
  stats.total = {
    allowed: parseInt(totalData.allowed || '0', 10),
    blocked: parseInt(totalData.blocked || '0', 10),
  };

  res.json(stats);
});

// Generic check endpoint -- other services can call this directly. The caller
// chooses user_id, resource and algorithm, so only expose it to trusted services.
app.post('/check', rateLimiter({ trustRequest: true }), (req, res) => {
  res.json({ allowed: true, remaining: req.rateLimitResult.remaining, retry_after: 0 });
});

// Example: a route with its OWN limit, stricter than the default, using a
// different algorithm entirely -- this is the "pluggable" requirement.
app.get('/api/login', rateLimiter({ algorithm: 'token-bucket', capacity: 5, refillPerSec: 0.5 }), (req, res) => {
  res.json({ data: 'logged in (example)', remaining: req.rateLimitResult.remaining });
});

const mode = config.naiveMode ? 'naive' : 'atomic';
app.listen(config.port, () => console.log(`listening on http://localhost:${config.port} (${mode} mode)`));
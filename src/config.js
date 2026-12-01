require('dotenv').config();
const os = require('node:os');

module.exports = {
  port: parseInt(process.env.PORT || '3000', 10),
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  // The racy implementation exists for benchmarking only, so it is opt-in.
  naiveMode: process.env.NAIVE_MODE === 'true',
  trustProxy: parseInt(process.env.TRUST_PROXY || '0', 10),
  instanceId: process.env.INSTANCE_ID || os.hostname(),
  rateLimit: {
    algorithm: process.env.RATE_LIMIT_ALGORITHM || 'fixed-window',
    max: parseInt(process.env.RATE_LIMIT_MAX || '10', 10),
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '10000', 10),
    capacity: parseInt(process.env.RATE_LIMIT_CAPACITY || '10', 10),
    refillPerSec: parseFloat(process.env.RATE_LIMIT_REFILL_PER_SEC || '1'),
  },
};

const redis = require('../redisClient');
const fixedWindow = require('../algorithms/fixedWindow');
const slidingWindowLog = require('../algorithms/slidingWindowLog');
const tokenBucket = require('../algorithms/tokenBucket');
const defaults = require('../config').rateLimit;
const { naiveMode } = require('../config');

const IMPLS = {
  'fixed-window': fixedWindow,
  'sliding-window-log': slidingWindowLog,
  'token-bucket': tokenBucket,
};

const unknownAlgorithm = (name) => `Unknown algorithm "${name}". Available: ${Object.keys(IMPLS).join(', ')}`;

const isId = (value) => (typeof value === 'string' && value !== '') || typeof value === 'number';

/**
 * Records an allow/block decision to Redis for the dashboard to read later.
 * Purely additive -- runs after the real rate-limit decision is already
 * made, and never influences it. Errors here are logged but swallowed, so a
 * stats-recording failure can never break the actual rate-limit response.
 */
async function recordStat(redis, algorithm, allowed) {
  const field = allowed ? 'allowed' : 'blocked';
  try {
    await redis.hincrby(`stats:${algorithm}`, field, 1);
    await redis.hincrby('stats:total', field, 1);
  } catch (err) {
    console.error('[stats] failed to record:', err.message);
  }
}

/**
 * Returns Express middleware pre-configured with the given limiter options.
 * Any route can mount its own instance with its own limits:
 *
 *   app.get('/login', rateLimiter({ algorithm: 'fixed-window', max: 5, windowMs: 60_000 }), handler)
 *   app.get('/search', rateLimiter({ algorithm: 'token-bucket', capacity: 20, refillPerSec: 2 }), handler)
 *
 * By default the server decides which counter a request uses: the client IP
 * (override with `keyBy`, e.g. the authenticated user's id) and the matched
 * route (override with `resource`). Request parameters cannot change either,
 * or the algorithm.
 *
 * `trustRequest: true` is for service-to-service checks (POST /check): the
 * caller supplies user_id, resource and algorithm. Only expose such a route to
 * callers you trust.
 */
function rateLimiter(overrides = {}) {
  const { trustRequest = false, keyBy = (req) => req.ip, ...limits } = overrides;
  const options = { ...defaults, ...limits };

  if (!Object.hasOwn(IMPLS, options.algorithm)) {
    throw new Error(unknownAlgorithm(options.algorithm));
  }

  // Which counter does this request count against?
  function identify(req) {
    if (!trustRequest) {
      // The route *pattern*, so /items/1 and /items/2 share one limit.
      const route = `${req.baseUrl}${req.route?.path ?? ''}`.toLowerCase() || '/';
      return { userId: keyBy(req), resource: options.resource ?? route, algorithm: options.algorithm };
    }

    const input = (name) => req.body?.[name] || req.query?.[name];
    const resource = input('resource') || 'default';
    return {
      userId: input('user_id'),
      // Prefixed so a /check caller can never touch a route's own counters.
      resource: isId(resource) ? `check:${resource}` : null,
      algorithm: input('algorithm') || options.algorithm,
    };
  }

  return async function (req, res, next) {
    const { userId, resource, algorithm } = identify(req);

    if (!Object.hasOwn(IMPLS, algorithm)) {
      return res.status(400).json({ error: unknownAlgorithm(algorithm) });
    }

    if (!isId(userId)) {
      return res.status(400).json({ error: trustRequest ? 'user_id is required' : 'could not identify client' });
    }

    if (resource === null) {
      return res.status(400).json({ error: 'resource must be a string' });
    }

    const impl = IMPLS[algorithm];
    const check = naiveMode ? impl.checkNaive : impl.checkAtomic;

    try {
      const result = await check(redis, { ...options, userId, resource, algorithm });

      await recordStat(redis, algorithm, result.allowed);

      res.set('X-RateLimit-Remaining', String(result.remaining));

      if (!result.allowed) {
        return res.status(429).json({ allowed: false, retry_after: result.retryAfterMs });
      }

      req.rateLimitResult = result;
      next(); // only reached if allowed -- this is what makes it real middleware
    } catch (err) {
      console.error('[rateLimiter] error:', err);
      res.status(503).json({ error: 'rate limiter unavailable' });
    }
  };
}

module.exports = { rateLimiter };

# Distributed Rate Limiter

A rate-limiting service and Express middleware backed by Redis. Several app instances share one limit, and atomic Lua scripts keep that limit exact under concurrent load.

## Architecture

```mermaid
flowchart LR
    C[Clients] --> N[nginx<br/>round robin]
    N --> A1[app 1]
    N --> A2[app 2]
    N --> A3[app 3]
    A1 --> R[(Redis<br/>Lua scripts)]
    A2 --> R
    A3 --> R
```

The app instances hold no rate-limit state. Every decision is made against Redis.

## Algorithms

| Algorithm | Redis structure | Memory per client | Behavior |
|---|---|---|---|
| `fixed-window` | counter | constant | Simple. Can admit up to 2x the limit around a window boundary. |
| `sliding-window-log` | sorted set | grows with the limit | Enforces the limit over any trailing window. |
| `token-bucket` | hash | constant | Allows bursts up to `capacity`, then `refillPerSec` sustained. |

## The race condition

Each algorithm has two implementations.

The **naive** one reads state from Redis, checks it in Node.js, then writes it back. Concurrent requests can all read the same old value before any of them writes, so they are all admitted:

```
request A: GET count -> 9
request B: GET count -> 9
request A: 9 < 10, SET count 10, allow
request B: 9 < 10, SET count 10, allow    (should have been rejected)
```

The **atomic** one (the default) does the read, check and write inside a single Lua script. Redis runs a script without interleaving other commands, so no request sees stale state.

## Results

Each cell is 20 runs of 1,000 concurrent requests for one user, with a limit of 10. Over-admission is how far above the limit a run went: 0% means exactly 10 requests were admitted, 900% means 100 were.

### Three instances behind nginx

| Algorithm | Naive: mean (min–max) | Atomic: mean (min–max) | Failed requests, naive / atomic |
|---|---|---|---|
| Fixed window | 2,112% (310–4,080) | **0% (0–0)** | 0 / 64 |
| Sliding window log | 168% (0–870) | **0% (0–0)** | 0 / 0 |
| Token bucket | 2,037% (480–5,230) | **0% (0–0)** | 0 / 0 |

All three instances answered requests in every benchmark.

### Single instance

| Algorithm | Naive: mean (min–max) | Atomic: mean (min–max) | Failed requests, naive / atomic |
|---|---|---|---|
| Fixed window | 9,049% (2,220–9,900) | **0% (0–0)** | 7 / 65 |
| Sliding window log | 444% (20–790) | **0% (0–0)** | 12 / 0 |
| Token bucket | 7,903% (1,300–9,900) | **0% (0–0)** | 75 / 0 |

Measured on 1 December 2026 on an Apple M5 with Redis 7.4 in Docker (Node.js 24 in the containers, Node.js 26 for the single instance and the load generator). Naive figures depend on timing and vary considerably between benchmarks. Failed requests (out of 20,000 per cell) got no rate-limit decision and are not counted as admitted.

## Quick start

Requires Docker, and Node.js 22.12 or later for the benchmark and tests.

```bash
docker compose up -d --build --wait
curl -i -X POST http://localhost:8080/check \
  -H 'Content-Type: application/json' \
  -d '{"user_id": "alice"}'
```

The `X-Instance-Id` response header shows which instance answered. The live dashboard is at <http://localhost:8080>.

## Reproducing the results

### Three instances

```bash
npm install

# atomic
NAIVE_MODE=false docker compose up -d --build --wait
BASE_URL=http://localhost:8080 npm run benchmark -- fixed-window 20

# naive
NAIVE_MODE=true docker compose up -d --wait --force-recreate app nginx
BASE_URL=http://localhost:8080 npm run benchmark -- fixed-window 20
```

Repeat with `sliding-window-log` and `token-bucket`. Recreate `nginx` whenever you recreate `app`, because it looks up the instance addresses only at startup.

### Single instance

```bash
docker compose up -d --wait redis
NAIVE_MODE=false npm start          # or NAIVE_MODE=true
npm run benchmark -- fixed-window 20    # in a second terminal
```

The benchmark assumes the default limits. It avoids starting a fixed-window run just before a window boundary. A token-bucket run lasting over a second could correctly admit more than 10, because tokens refill at 1 per second; the output includes the longest run time.

## HTTP API

`POST /check`

| Field | Required | Default |
|---|---|---|
| `user_id` | yes | |
| `resource` | no | `default` |
| `algorithm` | no | `RATE_LIMIT_ALGORITHM` |

| Status | Body |
|---|---|
| 200 | `{"allowed": true, "remaining": 9, "retry_after": 0}` |
| 429 | `{"allowed": false, "retry_after": 4200}` (milliseconds) |
| 400 | `{"error": "..."}` |
| 503 | `{"error": "rate limiter unavailable"}` |

The caller of `/check` chooses whose quota is used, and the endpoint has no authentication. Expose it only to trusted services.

`GET /stats` returns allowed and blocked counts per algorithm. `GET /api/login` is an example route with its own limit.

## Middleware

```js
const { rateLimiter } = require('./src/middleware/rateLimiter');

// 5 requests per minute per client IP
app.post('/login', rateLimiter({ algorithm: 'fixed-window', max: 5, windowMs: 60_000 }), handler);

// keyed by authenticated user instead of IP
app.get('/search', rateLimiter({ algorithm: 'token-bucket', capacity: 20, refillPerSec: 2, keyBy: (req) => req.user.id }), handler);
```

| Option | Default | Purpose |
|---|---|---|
| `keyBy` | `req.ip` | Identifies the client |
| `resource` | route pattern | Names the counter; routes with the same name share it |
| `trustRequest` | `false` | Lets the request supply `user_id`, `resource` and `algorithm`; for trusted callers only |

Request parameters cannot change a route's counter or algorithm unless `trustRequest` is set. The middleware uses this project's Redis client (`src/redisClient.js`).

## Configuration

Set these in the environment or in `.env` (see `.env.example`). Docker Compose passes only `NAIVE_MODE` through to the containers.

| Variable | Default |
|---|---|
| `PORT` | `3000` |
| `REDIS_URL` | `redis://localhost:6379` |
| `NAIVE_MODE` | `false` |
| `TRUST_PROXY` | `0` (number of reverse proxies in front of the app) |
| `INSTANCE_ID` | hostname |
| `RATE_LIMIT_ALGORITHM` | `fixed-window` |
| `RATE_LIMIT_MAX` | `10` |
| `RATE_LIMIT_WINDOW_MS` | `10000` |
| `RATE_LIMIT_CAPACITY` | `10` |
| `RATE_LIMIT_REFILL_PER_SEC` | `1` |

## Tests

```bash
docker compose up -d --wait redis
npm test
```

## Limitations

- **Clocks:** timestamps come from each app instance. Clock differences between hosts would skew windows and token refill. The containers here share one host clock. Using Redis `TIME` inside the scripts would remove the dependency.
- **Single Redis:** there is no replication or failover. If Redis is unavailable, requests are rejected with 503 (fail closed).
- **Client identity:** keying by IP groups users behind one NAT and does not stop a client that can change addresses. Use `keyBy` with an authenticated identity where possible.

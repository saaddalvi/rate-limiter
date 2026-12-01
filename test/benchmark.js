const BASE_URL = process.env.BASE_URL || 'http://localhost:3000';
const BATCH_SIZE = 1000;
const REQUESTS_PER_RUN = 1000;
const EXPECTED_MAX = 10;
const WINDOW_MS = parseInt(process.env.RATE_LIMIT_WINDOW_MS || '10000', 10);
const BOUNDARY_MARGIN_MS = 3000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fireRequest(userId, algorithm) {
  try {
    const res = await fetch(`${BASE_URL}/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: userId, algorithm }),
    });
    await res.arrayBuffer(); // drain the body so the connection is released
    return {
      ok: res.status === 200 || res.status === 429, // anything else is a failure, not a decision
      allowed: res.status === 200,
      instance: res.headers.get('x-instance-id'),
    };
  } catch (err) {
    return { ok: false, allowed: false };
  }
}

async function runOnce(algorithm) {
  // A fixed window legitimately admits up to 2x the limit if a run straddles a
  // window boundary, so don't start one just before the boundary.
  const msLeft = WINDOW_MS - (Date.now() % WINDOW_MS);
  if (algorithm === 'fixed-window' && msLeft < BOUNDARY_MARGIN_MS) await sleep(msLeft + 500);

  // Fresh user_id per run -- otherwise run 2 would inherit leftover state
  // (a half-full bucket, a stale window key) from run 1, and the runs
  // wouldn't be independent measurements of the same thing.
  const userId = `bench-${algorithm}-${Date.now()}-${Math.random()}`;
  const results = [];
  const startedAt = Date.now();

  for (let sent = 0; sent < REQUESTS_PER_RUN; sent += BATCH_SIZE) {
    const batch = Array.from({ length: BATCH_SIZE }, () => fireRequest(userId, algorithm));
    results.push(...(await Promise.all(batch)));
  }

  return { results, durationMs: Date.now() - startedAt };
}

function summarize(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / n;
  return { mean, min: Math.min(...values), max: Math.max(...values), stddev: Math.sqrt(variance) };
}

async function main() {
  const algorithm = process.argv[2] || 'fixed-window';
  const runs = parseInt(process.argv[3] || '5', 10);

  console.log(`Benchmarking "${algorithm}" at ${BASE_URL}: ${runs} runs x ${REQUESTS_PER_RUN} requests (limit=${EXPECTED_MAX})\n`);

  const allowedCounts = [];
  const durations = [];
  const perInstance = {};
  let totalErrors = 0;

  for (let i = 1; i <= runs; i++) {
    const { results, durationMs } = await runOnce(algorithm);
    const allowed = results.filter((r) => r.allowed).length;
    totalErrors += results.filter((r) => !r.ok).length;
    allowedCounts.push(allowed);
    durations.push(durationMs);

    for (const { ok, instance, allowed: wasAllowed } of results) {
      if (!ok || !instance) continue;
      perInstance[instance] ??= { served: 0, allowed: 0 };
      perInstance[instance].served += 1;
      if (wasAllowed) perInstance[instance].allowed += 1;
    }

    const overAdmitRate = ((Math.max(allowed - EXPECTED_MAX, 0) / EXPECTED_MAX) * 100).toFixed(1);
    console.log(`  Run ${i}: allowed=${allowed}  over-admit=${overAdmitRate}%  ${durationMs}ms`);
  }

  const allowedStats = summarize(allowedCounts);
  const overAdmitRates = allowedCounts.map((a) => (Math.max(a - EXPECTED_MAX, 0) / EXPECTED_MAX) * 100);
  const rateStats = summarize(overAdmitRates);

  console.log('\n--- Summary ---');
  console.log(`Allowed:      mean=${allowedStats.mean.toFixed(1)}  min=${allowedStats.min}  max=${allowedStats.max}  stddev=${allowedStats.stddev.toFixed(1)}`);
  console.log(`Over-admit %: mean=${rateStats.mean.toFixed(1)}%  min=${rateStats.min.toFixed(1)}%  max=${rateStats.max.toFixed(1)}%`);
  console.log(`Failed requests across all runs: ${totalErrors}`);
  console.log(`Longest run: ${Math.max(...durations)}ms`);
  console.log(`Instances that answered: ${Object.keys(perInstance).length}`);
  for (const [instance, { served, allowed }] of Object.entries(perInstance)) {
    console.log(`  ${instance}: served=${served}  allowed=${allowed}`);
  }
}

main();

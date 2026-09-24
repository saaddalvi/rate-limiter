const redis = require('./src/redisClient');
const { checkNaive } = require('./src/algorithms/tokenBucket');

(async () => {
  const opts = { userId: 'sanity', resource: 'test', capacity: 3, refillPerSec: 1 };

  console.log('Draining the bucket (should allow 3, then reject):');
  for (let i = 1; i <= 4; i++) {
    console.log(`Request ${i}:`, await checkNaive(redis, opts));
  }

  console.log('\nWaiting 2 seconds for refill...');
  await new Promise((r) => setTimeout(r, 2000));

  console.log('After waiting (should allow ~2 more, since refillPerSec=1):');
  for (let i = 1; i <= 3; i++) {
    console.log(`Request ${i}:`, await checkNaive(redis, opts));
  }

  process.exit(0);
})();
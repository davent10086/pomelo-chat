// Test-only dependency override, loaded solely into the isolated benchmark child.
if (process.env.NODE_ENV !== 'test' || !/^benchmark:[a-f0-9]{32}:$/.test(process.env.REDIS_KEY_PREFIX || '') ||
    !/^pomelo_benchmark_test_[a-f0-9]{32}$/.test(new URL(process.env.DATABASE_URL_TEST || 'mysql://localhost/').pathname.slice(1))) {
  throw new Error('Token bucket bypass requires an isolated benchmark database and Redis prefix');
}
require('../../server/src/infrastructure/token-bucket.ts').consumeTokenBuckets = async () => 0;
console.log('CAPACITY BENCHMARK: message token buckets bypassed in isolated child');

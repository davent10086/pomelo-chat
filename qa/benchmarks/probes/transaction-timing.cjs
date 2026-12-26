// Loaded only by the compiled local benchmark child. Never collect message bodies.
const { performance } = require('node:perf_hooks');
const { AsyncLocalStorage } = require('node:async_hooks');
const path = require('node:path');
if (process.env.APP_ENV !== 'test' || !process.send ||
    !/^\/pomelo_benchmark_test_[a-f0-9]{32}$/.test(new URL(process.env.DATABASE_URL_TEST).pathname) ||
    !/^benchmark:[a-f0-9]{32}:$/.test(process.env.REDIS_KEY_PREFIX))
  throw Error('Timing probe requires an isolated benchmark child');

const db = require(path.resolve('dist/infrastructure/database-query.js'));
const repo = require(path.resolve('dist/modules/messaging/repository.js'));
const clock = () => performance.timeOrigin + performance.now();
const scope = new AsyncLocalStorage();
let events = [];
const lock = repo.lockWriteConversation;
repo.lockWriteConversation = async (...args) => {
  const start = clock();
  const rows = await lock(...args);
  const span = scope.getStore();
  if (span) span.lockMs = clock() - start;
  return rows;
};
const transaction = db.withTransaction;
db.withTransaction = async (...args) => {
  const span = {};
  const start = clock();
  const result = await scope.run(span, () => transaction(...args));
  const end = clock();
  if (result?.inserted && result.row?.id)
    events.push({ id: result.row.id, commit: end, writeMs: end - start, lockMs: span.lockMs });
  return result;
};
const claim = repo.claimOutboxRows;
repo.claimOutboxRows = async (...args) => {
  const start = clock();
  const rows = await claim(...args);
  const end = clock();
  for (const row of rows)
    events.push({ id: row.message_id, claimed: end, claimMs: end - start, batchSize: rows.length });
  return rows;
};
const complete = repo.completeOutboxClaim;
repo.completeOutboxClaim = async (bindings, ...args) => {
  const result = await complete(bindings, ...args);
  if (result.affectedRows === 1) events.push({ id: bindings[0], done: clock() });
  return result;
};
process.on('message', ({requestId, command}) => {
  if (command === 'memory') return process.send({requestId, result:process.memoryUsage()});
  if (command !== 'timings') return;
  process.send({requestId, result: events});
  events = [];
});

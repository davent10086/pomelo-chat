process.env.TS_NODE_PROJECT = require('node:path').join(process.cwd(), 'server/tsconfig.json');
require('../../server/node_modules/ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { createRoomWriteQueue } = require('../../server/src/modules/messaging/room-write-queue');
const { trackDelivery, acknowledgeDelivery, stopDeliveryObservation } = require('../../server/src/modules/realtime/delivery-observation');
const { renderMessageMetrics } = require('../../server/src/infrastructure/message-metrics');
const repository = require('../../server/src/modules/messaging/repository');
const { better_chat } = require('../../server/src/infrastructure/redis');
const { startMessagePressure, stopMessagePressure } = require('../../server/src/modules/messaging/pressure');
const { admitMessage } = require('../../server/src/modules/messaging/pressure');
const { MessageOutboxWorker } = require('../../server/src/modules/messaging/outbox');

test('a write waking a nearly-finished empty outbox scan is delivered without the polling timer', async () => {
  const claim = repository.claimOutboxRows;
  const complete = repository.completeOutboxClaim;
  const renew = repository.renewOutboxLease;
  let release, scanned, reads = 0;
  const captured = new Promise(resolve => { scanned = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const queued = [], delivered = [];
  repository.claimOutboxRows = async () => {
    if (++reads === 1) { scanned(); await gate; return []; }
    return queued.length ? [{ message_id: queued.shift() }] : [];
  };
  repository.completeOutboxClaim = async () => ({ affectedRows: 1 });
  repository.renewOutboxLease = async () => ({ affectedRows: 1 });
  const worker = new MessageOutboxWorker(async id => { delivered.push(id); });
  try {
    worker.start();
    const first = worker.flush();
    await captured;
    assert.equal(reads, 1, "an idle queue needs only one SQL probe");
    queued.push(99);
    const wake = worker.flush();
    release();
    await Promise.all([first, wake]);
    assert.deepEqual(delivered, [99]);
  } finally {
    release(); await worker.stop();
    repository.claimOutboxRows = claim;
    repository.completeOutboxClaim = complete;
    repository.renewOutboxLease = renew;
  }
});

test('room/global admission is bounded, preserves order and releases capacity after errors', async () => {
  const enqueue = createRoomWriteQueue(() => ({ room: 2, global: 3 }));
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const order = [];
  const first = enqueue('a', async () => { await gate; order.push(1); throw Error('injected'); });
  const failed = assert.rejects(first, /injected/);
  const second = enqueue('a', async () => { order.push(2); });
  const third = enqueue('b', async () => { await gate; order.push(3); });
  assert.throws(() => enqueue('a', async () => {}), e => e.code === 'MESSAGE_OVERLOADED');
  assert.throws(() => enqueue('c', async () => {}), e => e.code === 'MESSAGE_OVERLOADED');
  release();
  await Promise.all([failed, second, third]);
  await new Promise(resolve => setImmediate(resolve));
  await enqueue('a', async () => order.push(4));
  assert.ok(order.indexOf(1) < order.indexOf(2));
  assert.equal(order.at(-1), 4);
});

test('receive measurements require the exact socket challenge and ignore duplicate receipts', () => {
  const socket = new EventEmitter(); socket.readyState = 1;
  const other = new EventEmitter(); other.readyState = 1;
  const count = () => Number(/pomelo_message_socket_receive_seconds_count (\d+)/.exec(renderMessageMetrics())?.[1] || 0);
  const before = count();
  const token = trackDelivery(socket, Date.now() - 2000);
  acknowledgeDelivery(other, token);
  assert.equal(count(), before);
  acknowledgeDelivery(socket, token);
  acknowledgeDelivery(socket, token);
  assert.equal(count(), before + 1);
  assert.match(renderMessageMetrics(), /pomelo_message_created_to_receive_seconds_count 1/);
  for (let i = 0; i < 128; i++) assert.ok(trackDelivery(socket));
  assert.equal(trackDelivery(socket), undefined);
  socket.emit('close');
  assert.match(renderMessageMetrics(), /pomelo_delivery_receipts_pending 0/);
  stopDeliveryObservation();
});

test('old room pressure isolates new-room writes and stale samples reject new work', async () => {
  const load = repository.loadOutboxPressure, evaluate = better_chat.eval, time = better_chat.time;
  repository.loadOutboxPressure = async () => [{ conversationId: 42, pending: 1, oldestSeconds: 30 }];
  better_chat.eval = async () => 0;
  better_chat.time = async () => ['100', '0'];
  const now = Date.now;
  try {
    await startMessagePressure();
    await assert.rejects(admitMessage(1, 'old', 'private', 42), e => e.reason === 'outbox_pressure');
    await admitMessage(1, 'healthy', 'private', 43);
    Date.now = () => now() + 10001;
    await assert.rejects(admitMessage(1, 'healthy', 'private', 43), e => e.reason === 'pressure_unavailable');
  } finally {
    Date.now = now;
    await stopMessagePressure();
    repository.loadOutboxPressure = load; better_chat.eval = evaluate; better_chat.time = time;
  }
});

test('calibrated defaults preserve private and user budgets and accept explicit rollback values', async t => {
  const keys = ['USER_RATE','USER_BURST','PRIVATE_RATE','PRIVATE_BURST','GROUP_RATE','GROUP_BURST','GLOBAL_RATE','GLOBAL_BURST'].map(key => 'MESSAGE_' + key);
  const before = keys.map(key => process.env[key]);
  t.after(() => keys.forEach((key,i) => {
    if (before[i] === undefined) delete process.env[key];
    else process.env[key] = before[i];
  }));
  for (const key of keys) delete process.env[key];
  const bucket = t.mock.method(require('../../server/src/infrastructure/token-bucket'), 'consumeTokenBuckets', async () => 0);
  const budgets = async type => {
    await admitMessage(1, 'calibration', type);
    return bucket.mock.calls.at(-1).arguments[0].map(({rate, capacity}) => [rate, capacity]);
  };
  assert.deepEqual(await budgets('private'), [[5,10], [10,20], [150,50]]);
  assert.deepEqual(await budgets('group'), [[5,10], [40,20], [150,50]]);
  process.env.MESSAGE_GROUP_RATE = '20';
  process.env.MESSAGE_GLOBAL_BURST = '100';
  assert.deepEqual(await budgets('group'), [[5,10], [20,20], [150,100]]);
});

test('claim only free slots and wake another room while the first delivery is blocked', {timeout: 3000}, async t => {
  let unblock, notify, idle;
  const blocked = new Promise(resolve => { unblock = resolve; });
  const delivered = new Promise(resolve => { notify = resolve; });
  const scanned = new Promise(resolve => { idle = resolve; });
  const pending = [1,2,3,4,5,6,7,8,9], batches = [];
  let running = 0, peak = 0;
  t.mock.method(repository, 'claimOutboxRows', async (_token, _lease, limit) => {
    assert.ok(limit > 0 && limit <= 8 - running);
    const ids = pending.splice(0, limit);
    if (ids.length) batches.push(ids);
    else if (running === 1) idle();
    return ids.map(message_id => ({message_id, failed_at:message_id === 9 ? new Date() : null}));
  });
  for (const key of ['renewOutboxLease','completeOutboxClaim'])
    t.mock.method(repository, key, async () => ({affectedRows:1}));
  const recovered = [];
  const worker = new MessageOutboxWorker(async (id, ctx) => {
    peak = Math.max(++running, peak);
    await Promise.resolve();
    if (id === 1) await blocked;
    if (ctx.recoverFromHistory) recovered.push(id);
    if (id === 10) notify();
    running--;
  });
  worker.start();
  const work = worker.flush();
  try {
    await scanned;
    pending.push(10);
    void worker.flush();
    await delivered;
    assert.equal(peak, 8);
    assert.deepEqual(batches, [[1,2,3,4,5,6,7,8],[9],[10]]);
    assert.deepEqual(recovered, [9]);
  } finally { unblock(); await work; await worker.stop(); }
});

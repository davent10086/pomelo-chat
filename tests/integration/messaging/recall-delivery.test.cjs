const assert = require('node:assert/strict');
const test = require('node:test');
const { serverRequire } = require('../../helpers/paths.cjs');
const { assertTestTarget } = require('../../helpers/environment.cjs');

assertTestTarget(process.env.DATABASE_URL_TEST);
serverRequire('ts-node/register/transpile-only');
const { initDatabase, closeDatabase } = require('../../../server/src/infrastructure/database');
const { Query, withTransaction } = require('../../../server/src/infrastructure/database-query');
const { createRecallWorker } = require('../../../server/src/modules/messaging/recall-delivery');
const { claimNextRecall, renewRecallLease, completeRecall, retractMessage } = require('../../../server/src/modules/messaging/repository');

test('legacy recalls migrate and competing workers isolate and retry failed deliveries', async t => {
	const workers = [];
	t.after(async () => {
		await Promise.all(workers.map(worker => worker.stop()));
		await closeDatabase();
	});
	await initDatabase();
	const { insertId: userId } = await Query(
		'INSERT INTO user (username, password, phone) VALUES (?, ?, ?)',
		['recall_worker', 'unused', 'recall_worker']
	);
	const room = 'recall-worker';
	const { insertId: conversationId } = await Query(
		'INSERT INTO conversation (room, type, target_id) VALUES (?, ?, ?)',
		[room, 'private', userId]
	);
	const insertMessage = async seq => {
		const { insertId } = await Query(
			`INSERT INTO message (conversation_id, room_seq, sender_id, receiver_id, content, room, type, media_type)
			 VALUES (?, ?, ?, ?, ?, ?, 'private', 'text')`,
			[conversationId, seq, userId, userId, 'test message', room]
		);
		return insertId;
	};

	const first = await insertMessage(1);
	await Query('DELETE FROM schema_migrations WHERE id LIKE ?', ['recall_outbox_%']);
	await Query(`ALTER TABLE message_recall_outbox DROP INDEX idx_recall_outbox_due,
		DROP COLUMN claim_token, DROP COLUMN lease_until, DROP COLUMN attempts, DROP COLUMN next_attempt_at`);
	await withTransaction(query => retractMessage(first, query));
	await initDatabase();

	assert.equal(await claimNextRecall('expired-worker', 60), first, 'queued legacy recall survives migration');
	await Query('UPDATE message_recall_outbox SET lease_until = DATE_SUB(NOW(), INTERVAL 1 SECOND) WHERE message_id = ?', [first]);
	assert.equal((await renewRecallLease(first, 'expired-worker', 60)).affectedRows, 0);
	assert.equal((await completeRecall(first, 'expired-worker')).affectedRows, 0);

	let entered, release;
	const started = new Promise(resolve => { entered = resolve; });
	const blocked = new Promise(resolve => { release = resolve; });
	const calls = [];
	const deliver = async id => {
		calls.push(id);
		if (id === first && calls.length === 1) {
			entered();
			await blocked;
			throw new Error('injected recall failure');
		}
	};
	const workerA = createRecallWorker(deliver);
	const workerB = createRecallWorker(deliver);
	workers.push(workerA, workerB);
	// Drive polling explicitly to keep wall-clock scheduling out of the race assertions.
	const setInterval = global.setInterval;
	const poll = t.mock.method(global, 'setInterval', callback => setInterval(callback, 60000));
	workerA.start();
	workerB.start();
	poll.mock.restore();
	const running = workerA.flush();
	try {
		await Promise.race([started, running.then(() => assert.fail('worker did not pick up the expired claim'))]);
		assert.equal((await completeRecall(first, 'expired-worker')).affectedRows, 0, 'stale token cannot delete a renewed claim');

		const second = await insertMessage(2);
		await withTransaction(query => retractMessage(second, query));
		await workerB.flush();
		assert.deepEqual(calls, [first, second], 'competing worker skips the live claim and handles the next recall');
		assert.deepEqual(await Query('SELECT message_id FROM message_recall_outbox WHERE message_id = ?', [second]), []);
	} finally {
		release();
	}
	await running;
	const [retry] = await Query('SELECT attempts, claim_token FROM message_recall_outbox WHERE message_id = ?', [first]);
	assert.equal(retry.attempts, 1);
	assert.equal(retry.claim_token, null);
	await Query('UPDATE message_recall_outbox SET next_attempt_at = NOW() WHERE message_id = ?', [first]);
	await Promise.all([workerA.flush(), workerB.flush()]);
	assert.equal(calls.filter(id => id === first).length, 2, 'backed-off record is delivered once when due');
	assert.deepEqual(await Query('SELECT message_id FROM message_recall_outbox'), []);
});

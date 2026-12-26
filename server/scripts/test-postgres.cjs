require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('crypto');
assert(process.env.DATABASE_URL_TEST);
process.env.NODE_ENV = 'test';
const { initDatabase, closeDatabase } = require('../src/infrastructure/database');
const { Query, withTransaction } = require('../src/infrastructure/database-query');
const m = require('../src/modules/messaging/repository');
const a = require('../src/modules/assistant/repository');
const { persistMessage } = require('../src/modules/messaging/persistence');
const { conversationDirectory } = require('../src/read-models/social');
const room = randomUUID();
async function run() {
	await initDatabase();
	await initDatabase();
	const rollback = Error('rollback');
	try {
		await withTransaction(async q => {
			const { insertId: id } = await q('INSERT INTO "user" SET ?', {
				username: room,
				password: 'fixture',
				phone: room
			});
			assert(id);
			const msg = {
				sender_id: id,
				receiver_id: id,
				content: 'test',
				room,
				type: 'private',
				media_type: 'text',
				status: 0,
				file_size: 0
			};
			const first = await persistMessage(q, { ...msg });
			const [lock] = await m.lockWriteConversation([room], q);
			const second = await persistMessage(q, { ...msg }, lock);
			assert(second > first);
			await m.advanceReadCursor([lock.id, id, 2], q);
			await m.advanceReadCursor([lock.id, id, 1], q);
			assert.equal(
				(
					await q('SELECT last_read_seq FROM conversation_read WHERE conversation_id=?', [lock.id])
				)[0].last_read_seq,
				2
			);
			assert.equal(
				(await q('SELECT total FROM message_statistics WHERE room=?', [room]))[0].total,
				2
			);
			await a.insertPendingAction([room, id, 'create_tasks', '{}', Date.now() / 1000 + 60], q);
			const [action] = await a.findOwnedAction([room, id], q);
			assert.equal(action.userId, id);
			assert(action.expiresAt > Date.now());
			const args = [id, room, room, 0, 'todo', null, null];
			const task = await a.insertTaskIdempotently(args, q);
			assert.equal((await a.insertTaskIdempotently(args, q)).insertId, task.insertId);
			await m.retractMessage(first, q);
			throw rollback;
		});
	} catch (e) {
		if (e !== rollback) throw e;
	}
	assert.equal((await Query('SELECT id FROM message WHERE room=?', [room])).length, 0);
	await conversationDirectory(1, '', 'all', false, 10, 0);
	await m.loadOutboxPressure();
	console.log('PostgreSQL transaction, cursor, action, idempotency and rollback passed');
}
run()
	.catch(e => {
		console.error(e);
		process.exitCode = 1;
	})
	.finally(closeDatabase);

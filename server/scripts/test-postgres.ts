import assert from 'node:assert/strict';
import { randomUUID } from 'crypto';
assert(process.env.DATABASE_URL_TEST);
import { assertTestDatabaseTarget } from '../src/infrastructure/database-config';
assertTestDatabaseTarget(decodeURIComponent(new URL(process.env.DATABASE_URL_TEST).pathname.slice(1)));
process.env.NODE_ENV = 'test';
import { initDatabase, closeDatabase } from '../src/infrastructure/database';
import { Query, withTransaction } from '../src/infrastructure/database-query';
import * as m from '../src/modules/messaging/repository';
import * as a from '../src/modules/assistant/repository';
import { persistMessage } from '../src/modules/messaging/persistence';
import { conversationDirectory } from '../src/read-models/social';
const room = randomUUID();
async function run() {
	await initDatabase();
	await initDatabase();
	const rollback = Error('rollback');
	try {
		await withTransaction(async q => {
			const { insertId: id } = await q<{ insertId: number }>('INSERT INTO "user" SET ?', {
				username: room,
				password: 'fixture',
				phone: room
			});
			assert(id);
			const msg: import('../src/modules/messaging/persistence').PersistedMessage = {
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
			const [lock] = await m.lockWriteConversation<{ id: number; last_seq: number; last_event_seq: number }[]>([room], q);
			const second = await persistMessage(q, { ...msg }, lock);
			assert(second > first);
			await m.advanceReadCursor([lock.id, id, 2], q);
			await m.advanceReadCursor([lock.id, id, 1], q);
			assert.equal(
				(
					await q<{ last_read_seq: number }[]>('SELECT last_read_seq FROM conversation_read WHERE conversation_id=?', [lock.id])
				)[0].last_read_seq,
				2
			);
			assert.equal(
				(await q<{ total: number }[]>('SELECT total FROM message_statistics WHERE room=?', [room]))[0].total,
				2
			);
			await a.insertPendingAction([room, id, 'create_tasks', '{}', Date.now() / 1000 + 60], q);
			const [action] = await a.findOwnedAction<{ userId: number; expiresAt: number }[]>([room, id], q);
			assert.equal(action.userId, id);
			assert(action.expiresAt > Date.now());
			const args = [id, room, room, 0, 'todo', null, null];
			const task = await a.insertTaskIdempotently<{ insertId: number }>(args, q);
			assert.equal((await a.insertTaskIdempotently<{ insertId: number }>(args, q)).insertId, task.insertId);
			await m.retractMessage(first, q);
			throw rollback;
		});
	} catch (e) {
		if (e !== rollback) throw e;
	}
	assert.equal((await Query<{ id: number }[]>('SELECT id FROM message WHERE room=?', [room])).length, 0);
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

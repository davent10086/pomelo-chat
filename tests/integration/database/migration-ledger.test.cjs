const test = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../../helpers/paths.cjs');
if (process.env.TEST_LAYER !== 'integration') throw new Error('Integration test runner required');
require('../../helpers/environment.cjs').assertTestTarget(process.env.DATABASE_URL_TEST);
serverRequire('ts-node/register/transpile-only');
const { default: db, initDatabase, closeDatabase } = serverRequire('./src/infrastructure/database');

test('adopt legacy markers, reject checksum drift and roll back earlier steps atomically', async t => {
	t.after(closeDatabase);
	await initDatabase();
	const ledger = async () => (await db.query('SELECT id,checksum,applied_at FROM schema_migrations ORDER BY id')).rows;
	const initial = await ledger();
	assert.equal(initial.length,4);
	for (const row of initial) assert.match(row.checksum,/^[a-f0-9]{64}$/);
	await db.query('ALTER TABLE schema_migrations DROP COLUMN checksum');
	await initDatabase();
	assert.deepEqual(await ledger(),initial);
	await db.query("DELETE FROM schema_migrations WHERE id='outbox_pending_conversation_v1'");
	await db.query('DROP INDEX idx_outbox_room_pending');
	await db.query("UPDATE schema_migrations SET checksum='modified' WHERE id='system_integrity_v1'");
	await assert.rejects(initDatabase(), /checksum mismatch: system_integrity_v1/);
	assert.equal((await ledger()).length,3);
	assert.equal((await db.query("SELECT to_regclass('public.idx_outbox_room_pending') AS name")).rows[0].name,null);
	await db.query("UPDATE schema_migrations SET checksum=NULL WHERE id='system_integrity_v1'");
	await initDatabase();
	assert.equal((await ledger()).length,4);
});

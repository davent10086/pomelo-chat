import { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { databaseSettings, assertSafeTestDatabaseConfiguration } from './database-config';
export { assertTestDatabaseTarget } from './database-config';
import { disconnectPrisma } from './prisma';

const db = new Pool({ ...databaseSettings, max: 2, connectionTimeoutMillis: 5000 });
export default db;
export const assertDatabaseConnection = async () => {
	assertSafeTestDatabaseConfiguration();
	await db.query('SELECT 1');
};
export const initDatabase = async () => {
	assertSafeTestDatabaseConfiguration();
	const client = await db.connect();
	try {
		await client.query('BEGIN');
		await client.query("SELECT pg_advisory_xact_lock(hashtext('pomelo.schema'))");
		const { rows } = await client.query(
			"SELECT to_regclass('public.schema_migrations') AS migrations"
		);
		if (!rows[0].migrations)
			await client.query(readFileSync(join(__dirname, 'database/postgres.sql'), 'utf8'));
		else if (
			!(
				await client.query(
					"SELECT 1 FROM pg_attribute WHERE attrelid='message_outbox'::regclass AND attname='conversation_id' AND NOT attisdropped"
				)
			).rowCount
		) {
			await client.query(
				`ALTER TABLE message_outbox ADD COLUMN conversation_id INTEGER; UPDATE message_outbox o SET conversation_id=m.conversation_id FROM message m WHERE o.message_id=m.id; ALTER TABLE message_outbox ALTER COLUMN conversation_id SET NOT NULL; CREATE INDEX idx_outbox_room_pending ON message_outbox(conversation_id,delivered_at,message_id);`
			);
		}
		if (
			!(
				await client.query(
					"SELECT 1 FROM pg_attribute WHERE attrelid='message_recall_outbox'::regclass AND attname='next_attempt_at' AND NOT attisdropped"
				)
			).rowCount
		)
			await client.query(
				'ALTER TABLE message_recall_outbox ADD COLUMN claim_token varchar(64), ADD COLUMN lease_until timestamptz(3), ADD COLUMN attempts integer NOT NULL DEFAULT 0, ADD COLUMN next_attempt_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP; CREATE INDEX idx_recall_outbox_due ON message_recall_outbox(next_attempt_at,message_id)'
			);
		if (
			!(await client.query("SELECT 1 FROM schema_migrations WHERE id='system_integrity_v1'"))
				.rowCount
		)
			await client.query(readFileSync(join(__dirname, 'database/repair.sql'), 'utf8'));
		if (
			process.env.AI_VECTOR_SEARCH === 'true' &&
			!(await client.query("SELECT to_regclass('public.message_embedding') AS vectors")).rows[0]
				.vectors
		)
			await client.query(readFileSync(join(__dirname, 'database/vector.sql'), 'utf8'));
		await client.query('COMMIT');
	} catch (error) {
		await client.query('ROLLBACK');
		throw error;
	} finally {
		client.release();
	}
};
export const closeDatabase = async () => {
	await Promise.all([disconnectPrisma(), db.end()]);
};

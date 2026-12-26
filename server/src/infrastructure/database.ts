import { Pool } from 'pg';
import { applyMigrations } from './database/versioned-schema';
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
		await applyMigrations(client, process.env.AI_VECTOR_SEARCH === 'true');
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

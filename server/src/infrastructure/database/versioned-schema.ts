import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PoolClient } from 'pg';

// Append new migrations. Existing deployments and MySQL imports may already have the baseline.
const migrations = [
	{ id: 'postgres_baseline_v1', file: 'postgres.sql' },
	{ id: 'outbox_pending_conversation_v1', file: 'outbox-conversation.sql' },
	{ id: 'recall_outbox_delivery_v1', file: 'recall-outbox.sql' },
	{ id: 'system_integrity_v1', file: 'repair.sql' },
	{ id: 'message_embedding_v1', file: 'vector.sql', vector: true }
] satisfies Array<{ id: string; file: string; vector?: boolean }>;

/** Called under the schema advisory lock in the same transaction as all DDL and markers. */
export async function applyMigrations(client: PoolClient, vectorsEnabled: boolean) {
	const { rows } = await client.query("SELECT to_regclass('public.schema_migrations') AS migrations");
	const steps = migrations.map(step => {
		const sql = readFileSync(join(__dirname, step.file), 'utf8').replace(/\r\n/g, '\n');
		return { ...step, sql, checksum: createHash('sha256').update(sql).digest('hex') };
	});
	const baseline = steps[0];
	if (!rows[0].migrations) await client.query(baseline.sql);
	const ledger = await client.query<{ id: string; checksum?: string | null }>('SELECT * FROM schema_migrations');
	if (!ledger.fields.some(field => field.name === 'checksum'))
		await client.query('ALTER TABLE schema_migrations ADD COLUMN checksum varchar(64)');
	const applied = new Map(ledger.rows.map(row => [row.id, row.checksum]));
	for (const step of steps) {
		const existing = applied.get(step.id);
		if (existing !== undefined && existing !== null) {
			if (existing !== step.checksum) throw new Error('Migration checksum mismatch: ' + step.id);
			continue;
		}
		if (step.vector && !vectorsEnabled) continue;
		// Historical repairs must never be replayed if their legacy marker already exists.
		const repaired = step.id === 'system_integrity_v1' && applied.has(step.id);
		if (step !== baseline && !repaired) await client.query(step.sql);
		await client.query(
			'INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET checksum=EXCLUDED.checksum',
			[step.id, step.checksum]
		);
	}
}

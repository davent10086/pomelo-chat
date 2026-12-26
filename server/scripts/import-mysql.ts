// Run with writers stopped. Requires an empty, separate PostgreSQL database.
import fs from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import mysql from 'mysql2/promise';
import { parse, type DotenvParseOutput } from 'dotenv';
import type { RowDataPacket } from 'mysql2';
interface TableInfo extends RowDataPacket { TABLE_NAME: string; AUTO_INCREMENT: string | number | null }
interface ColumnInfo extends RowDataPacket { Field: string; Type: string }
export function loadConfigs(source: string, target: string) {
	const directory = fs.realpathSync(process.env.POMELO_IMPORT_DIR || path.resolve(__dirname, '..'));
	const files = new Map<string, string>();
	for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
		if (entry.isFile() && /^[\w-][\w.-]*\.env$/i.test(entry.name))
			files.set(entry.name, path.join(directory, entry.name));
	}
	if (!files.has(source) || !files.has(target) || source === target)
		throw new Error('Specify two distinct .env filenames in the import directory');
	const read = (name: string) => parse(fs.readFileSync(files.get(name)!));
	return [read(source), read(target)];
}
const settings = (e: DotenvParseOutput) => ({
	host: e.DB_HOST,
	port: Number(e.DB_PORT),
	user: e.DB_USER,
	password: e.DB_PASSWORD,
	database: e.DB_NAME
});
const tables =
	'user friend_group friend group_chat group_members conversation conversation_read message file_metadata message_attachment message_statistics message_outbox message_recall_outbox assistant_action assistant_memory assistant_task mcp_audit_log schema_migrations'.split(
		' '
	);
async function run() {
	const [source, target] = loadConfigs(process.argv[2], process.argv[3]);
	const src = await mysql.createConnection({
		...settings(source),
		timezone: '+08:00',
		supportBigNumbers: true,
		bigNumberStrings: true
	});
	const dest = new Client(settings(target));
	try {
		await dest.connect();
		await dest.query('BEGIN');
		await dest.query(
			fs.readFileSync(__dirname + '/../src/infrastructure/database/postgres.sql', 'utf8')
		);
		await src.query("SET time_zone = '+08:00'");
		await src.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
		const [list] = await src.query<TableInfo[]>(
			'SELECT TABLE_NAME, AUTO_INCREMENT FROM information_schema.tables WHERE table_schema=database()'
		);
		if (list.some(t => !tables.includes(t.TABLE_NAME))) throw Error('Unmapped source tables');
		for (const table of tables) {
			const ident = '"' + table + '"';
			const [columns] = await src.query<ColumnInfo[]>('SHOW COLUMNS FROM ??', [table]);
			const names = columns.map(c => c.Field);
			if (names.some(n => !/^\w+$/.test(n))) throw Error('Invalid source column');
			const fields = names.map(n => '"' + n + '"').join(',');
			let count = 0;
			for (;;) {
				const [rows] = await src.query<RowDataPacket[]>(
					'SELECT * FROM ?? ORDER BY ' +
						(names.includes('id')
							? 'id'
							: 'message_id' + (table === 'message_attachment' ? ',file_id' : '')) +
						' LIMIT 500 OFFSET ?',
					[table, count]
				);
				if (!rows.length) break;
				const values: unknown[] = [];
				const groups = rows.map(
					row =>
						'(' +
						columns
							.map(c => {
								let value = row[c.Field];
								if (value !== null && value !== undefined && c.Type === 'json') value = JSON.stringify(value);
								return '$' + values.push(value);
							})
							.join(',') +
						')'
				);
				const inserted = await dest.query(
					'INSERT INTO ' + ident + ' (' + fields + ') VALUES ' + groups.join(','),
					values
				);
				if (inserted.rowCount !== rows.length) throw Error(table + ' incomplete');
				count += rows.length;
			}
			const next = list.find(t => t.TABLE_NAME === table)?.AUTO_INCREMENT;
			if (next)
				await dest.query("SELECT setval(pg_get_serial_sequence($1,'id'),$2,false)", [ident, next]);
			if (Number((await dest.query('SELECT count(*) FROM ' + ident)).rows[0].count) !== count)
				throw Error(table + ' mismatch');
			console.log(table, count);
		}
		await dest.query('COMMIT');
	} finally {
		await src.end();
		await dest.end();
	}
}
if (require.main === module) run().catch(e => {
	console.error(e.code, e.message);
	process.exitCode = 1;
});

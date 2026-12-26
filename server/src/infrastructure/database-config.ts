import { boundedInteger } from '../shared/validation';
let host = process.env.DB_HOST || '127.0.0.1';
let port = boundedInteger('DB_PORT', 5432, 1, 65535);
let user = process.env.DB_USER || 'pomelo';
let password = process.env.DB_PASSWORD || '';
let database = process.env.DB_NAME || 'pomelo_chat';
const testDatabaseUrl = process.env.DATABASE_URL_TEST || process.env.TEST_DATABASE_URL;
const connectionUrl = testDatabaseUrl || process.env.DATABASE_URL;
let ssl: { rejectUnauthorized: boolean } | undefined;
let connectionLimit = 10;

/** Test databases must be unmistakably named so an accidental test run cannot write production data. */
export const assertTestDatabaseTarget = (databaseName: string): void => {
	if (!/(^|[_-])test([_-]|$)|[_-]test$/i.test(databaseName)) {
		throw new Error(
			`Refusing to run tests against non-test database: ${databaseName}. Configure DATABASE_URL_TEST.`
		);
	}
};

if (connectionUrl) {
	try {
		const parsed = new URL(connectionUrl);
		if (!['postgresql:', 'postgres:'].includes(parsed.protocol))
			throw new Error('Expected postgresql URL');
		if (parsed.hash || parsed.pathname.length < 2) throw new Error('Expected a database name');
		for (const key of parsed.searchParams.keys())
			if (!['sslmode', 'ssl-mode', 'connection_limit'].includes(key))
				throw new Error('Unsupported URL option');
		const sslMode = (parsed.searchParams.get('sslmode') || parsed.searchParams.get('ssl-mode'))
			?.toUpperCase()
			.replace('-', '_');
		if (sslMode && !['REQUIRED', 'VERIFY_IDENTITY'].includes(sslMode))
			throw new Error('Unsupported TLS mode');
		if (sslMode) ssl = { rejectUnauthorized: true };
		const limit = parsed.searchParams.get('connection_limit');
		if (limit !== null) {
			if (!/^\d+$/.test(limit) || Number(limit) < 1 || Number(limit) > 100)
				throw new Error('Invalid connection_limit');
			connectionLimit = Number(limit);
		}
		host = parsed.hostname;
		port = Number(parsed.port || 5432);
		user = decodeURIComponent(parsed.username);
		password = decodeURIComponent(parsed.password);
		database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
	} catch {
		throw new Error(
			'Database URL must be postgresql:// with a database name; supported options: ssl-mode=REQUIRED|VERIFY_IDENTITY, connection_limit=1..100'
		);
	}
}

if (!Number.isSafeInteger(port) || port < 1 || port > 65535 || !host || !user || !database)
	throw new Error('Invalid database configuration');
if (
	process.env.NODE_ENV === 'production' &&
	!connectionUrl &&
	(!process.env.DB_HOST ||
		!process.env.DB_USER ||
		!process.env.DB_NAME ||
		process.env.DB_PASSWORD === undefined)
)
	throw new Error(
		'Production requires DATABASE_URL or explicit DB_HOST/DB_USER/DB_PASSWORD/DB_NAME'
	);
export const databaseSettings = { host, port, user, password, database, ssl, connectionLimit };
export const databaseUrl = (() => {
	const url = new URL('postgresql://localhost');
	url.hostname = host;
	url.port = String(port);
	url.username = user;
	url.password = password;
	url.pathname = '/' + database;
	return url.toString();
})();
export const assertSafeTestDatabaseConfiguration = (): void => {
	if (process.env.NODE_ENV !== 'test' && process.env.APP_ENV !== 'test') return;
	if (!testDatabaseUrl)
		throw new Error(
			'DATABASE_URL_TEST (or TEST_DATABASE_URL) is required when running database tests'
		);
	assertTestDatabaseTarget(database);
};

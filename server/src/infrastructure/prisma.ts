import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, Prisma } from '../generated/prisma/client';
import { databaseSettings, assertSafeTestDatabaseConfiguration } from './database-config';
import type { SqlQuery } from '../shared/actor';

const adapter = new PrismaPg({
	...databaseSettings,
	options: '-c timezone=UTC',
	max: databaseSettings.connectionLimit,
	connectionTimeoutMillis: 5000
});
export const encodeDatabaseValues = <T>(value: T): T => value;
export const prisma = new PrismaClient({
	adapter,
	transactionOptions: { maxWait: 5000, timeout: 15000 }
});
export type OrmClient = Omit<
	typeof prisma,
	'$connect' | '$disconnect' | '$on' | '$transaction' | '$extends' | '$use'
>;
const executors = new WeakMap<SqlQuery, OrmClient>();
export const bindOrmExecutor = (query: SqlQuery, client: OrmClient): SqlQuery => {
	executors.set(query, client);
	return query;
};

/** Preserve public numeric IDs/cursors without silently rounding a BIGINT. */
export const normalizeDatabaseValue = (value: unknown): unknown => {
	if (typeof value === 'bigint') {
		const number = Number(value);
		if (!Number.isSafeInteger(number))
			throw new RangeError('Database integer exceeds API safe range');
		return number;
	}
	if (Array.isArray(value)) return value.map(normalizeDatabaseValue);
	if (value instanceof Date) return value;
	if (value instanceof Uint8Array || value === null) return value;
	if (value instanceof Prisma.Decimal) return value.toNumber();
	if (typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, child]) => [key, normalizeDatabaseValue(child)])
		);
	return value;
};

export const databaseError = (error: unknown): unknown => {
	if (error instanceof Prisma.PrismaClientValidationError)
		return Object.assign(new Error('Database query validation failed'), {
			code: 'PRISMA_VALIDATION'
		});
	if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return error;
	const driver = error.meta?.driverAdapterError as
		{ cause?: { originalCode?: string; constraint?: { index?: string } } } | undefined;
	const nativeCode = String(error.meta?.code || driver?.cause?.originalCode || '');
	if (error.code === 'P2034' || ['40P01', '40001'].includes(nativeCode))
		return Object.assign(new Error('Database transaction deadlock'), {
			code: 'ER_LOCK_DEADLOCK',
			errno: 1213
		});
	if (error.code === 'P2002' || nativeCode === '23505') {
		const target = error.meta?.target;
		const index =
			typeof target === 'string' ? target : Array.isArray(target) ? target.join(',') : '';
		const rawIndex =
			driver?.cause?.constraint?.index ||
			/(?:for key|unique constraint) ["'`]([^"'`]+)["'`]/i.exec(
				String(error.meta?.message || '')
			)?.[1] ||
			'';
		return Object.assign(new Error(`Database unique constraint conflict: ${index || rawIndex}`), {
			code: 'ER_DUP_ENTRY',
			errno: 1062
		});
	}
	// Do not log Prisma's formatted call arguments (they can contain password hashes).
	return Object.assign(new Error(`Database request failed (${error.code})`), {
		code: error.code,
		databaseCode: nativeCode || undefined
	});
};

/** A custom SqlQuery remains a supported test/adapter boundary; real transactions use their own tx. */
export const ormQuery = async <T>(
	query: SqlQuery,
	operation: (client: OrmClient) => Promise<unknown>,
	fallback: () => Promise<T>
): Promise<T> => {
	const client = executors.get(query);
	if (!client) return fallback();
	assertSafeTestDatabaseConfiguration();
	try {
		return normalizeDatabaseValue(await operation(client)) as T;
	} catch (error) {
		throw databaseError(error);
	}
};

export const disconnectPrisma = (): Promise<void> => prisma.$disconnect();

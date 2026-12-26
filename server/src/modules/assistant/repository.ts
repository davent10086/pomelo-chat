import { taskSnapshot, type Snapshot } from './task-change';
import { Query, withTransaction } from '../../infrastructure/database-query';
import type { SqlQuery } from '../../shared/actor';
export const pruneExpiredActions = (): Promise<unknown> =>
	Query(
		"DELETE FROM assistant_action WHERE ctid IN (SELECT ctid FROM assistant_action WHERE expires_at < NOW() - make_interval(days => (30)::int) AND status <> 'executing' LIMIT 1000)"
	);
export const pruneAuditLogs = (): Promise<unknown> =>
	Query('DELETE FROM mcp_audit_log WHERE ctid IN (SELECT ctid FROM mcp_audit_log WHERE created_at < NOW() - make_interval(days => (90)::int) LIMIT 1000)');
export const findOwnedAction = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`SELECT id, user_id AS "userId", type, payload, selection, result, status,
	 expires_at AS "expiresAt", lease_until AS "leaseUntil" FROM assistant_action WHERE id = ? AND user_id = ?`,
		bindings
	);
};

export const findOwnedMemory = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'SELECT id, content FROM assistant_memory WHERE user_id = ? AND id = ? LIMIT 1',
		bindings
	);
};

export const insertPendingAction = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`INSERT INTO assistant_action (id, user_id, type, payload, expires_at) VALUES (?, ?, ?, ?::jsonb, to_timestamp(?))`,
		bindings
	);
};

export const listOwnedTasks = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`SELECT id, title, assignee, due, status, source_room AS "sourceRoom", created_at AS "createdAt", updated_at AS "updatedAt"
		 FROM assistant_task WHERE user_id = ? ORDER BY status ASC, updated_at DESC`,
		bindings
	);
};

export const insertTaskIdempotently = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`INSERT INTO assistant_task (user_id, source_room, confirmation_id, source_index, title, assignee, due)
			 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id,confirmation_id,source_index) DO UPDATE SET id = assistant_task.id`,
		bindings
	);
};

export const findTaskByConfirmation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'SELECT id FROM assistant_task WHERE user_id = ? AND confirmation_id = ? AND source_index = ?',
		bindings
	);
};

export const claimPendingAction = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`UPDATE assistant_action SET status = 'executing', selection = ?::jsonb, lease_until = NOW() + make_interval(secs => 45)
				 WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > NOW()`,
		bindings
	);
};

export const reclaimExecutingAction = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`UPDATE assistant_action SET lease_until = NOW() + make_interval(secs => 45)
				 WHERE id = ? AND user_id = ? AND status = 'executing' AND (lease_until IS NULL OR lease_until <= NOW())`,
		bindings
	);
};

export const completeAction = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`UPDATE assistant_action SET status = 'completed', result = ?::jsonb, lease_until = NULL WHERE id = ? AND user_id = ? AND status = 'executing'`,
		bindings
	);
};

export const expireExecutionLease = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`UPDATE assistant_action SET lease_until = NOW() WHERE id = ? AND user_id = ? AND status = 'executing'`,
		bindings
	);
};

export const cancelPendingAction = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`UPDATE assistant_action SET status = 'cancelled'
			 WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > NOW()`,
		bindings
	);
};

export const updateOwnedTaskStatus = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('UPDATE assistant_task SET status = ? WHERE id = ? AND user_id = ?', bindings);
};

export const insertMcpAudit = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`INSERT INTO mcp_audit_log
		 (user_id, server_name, tool, event, requires_confirmation, confirmed, status, error_message)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		bindings
	);
};

export const listFilteredTasks = <T = unknown>(
	bindings: unknown,
	context: { conditions: string[] },
	executor: SqlQuery = Query
): Promise<T> => {
	const { conditions } = context;
	return executor<T>(
		`SELECT id, title, assignee, due, status, source_room AS "sourceRoom"
				 FROM assistant_task WHERE ${conditions.join(' AND ')} ORDER BY id DESC LIMIT ?`,
		bindings
	);
};

export const searchOwnedMemories = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`
				SELECT id, category, content, created_at, updated_at
				FROM assistant_memory
				WHERE user_id = ? AND (? = '' OR content ILIKE ? OR category ILIKE ?)
				ORDER BY updated_at DESC
				LIMIT ?
			`,
		bindings
	);
};

export const saveMemoryIdempotently = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'INSERT INTO assistant_memory (user_id, category, content, confirmation_id) VALUES (?, ?, ?, ?) ON CONFLICT (user_id,confirmation_id) DO UPDATE SET id = assistant_memory.id',
		bindings
	);
};

export const deleteOwnedMemory = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('DELETE FROM assistant_memory WHERE user_id = ? AND id = ?', bindings);
};

/** Deletion and its durable receipt commit together, including recovery of older interrupted actions. */
export const deleteMemoryAndCompleteAction = async (
	id: string,
	userId: number,
	memoryId: number
): Promise<Record<string, unknown>> =>
	withTransaction(async executor => {
		const owned = await executor<Array<{ id: string }>>(
			"SELECT id FROM assistant_action WHERE id = ? AND user_id = ? AND type = 'forget_memory' AND status = 'executing' FOR UPDATE",
			[id, userId]
		);
		if (!owned.length) throw new Error('Memory action is no longer executing');
		const removed = await deleteOwnedMemory<{ affectedRows: number }>([userId, memoryId], executor);
		const result = {
			type: 'forget_memory',
			deleted: removed.affectedRows,
			alreadyDeleted: removed.affectedRows === 0
		};
		await completeAction([JSON.stringify(result), id, userId], executor);
		return result;
	});

export const ownedTaskSnapshot = async (userId: number, id: number, executor?: SqlQuery) => {
	const rows = await (executor || Query)<Snapshot[]>(
		'SELECT id,title,due,assignee,status FROM assistant_task WHERE user_id=? AND id=?' +
			(executor ? ' FOR UPDATE' : ''),
		[userId, id]
	);
	return taskSnapshot.parse(rows[0]);
};

export const applyTaskChange = async (
	id: string,
	userId: number,
	payload: Record<string, unknown>
) =>
	withTransaction(async executor => {
		const owned = await executor<Array<{ id: string }>>(
			"SELECT id FROM assistant_action WHERE id=? AND user_id=? AND type='change_task' AND status='executing' FOR UPDATE",
			[id, userId]
		);
		if (!owned.length) throw new Error('Task action is no longer executing');
		const before = taskSnapshot.parse(payload.before);
		const after = taskSnapshot.nullable().parse(payload.after);
		const current = await ownedTaskSnapshot(userId, before.id, executor);
		if (JSON.stringify(current) !== JSON.stringify(before) || (after && after.id !== current.id))
			throw new Error('Task changed. Request a new preview.');
		const changed = after
			? await executor<{ affectedRows: number }>(
					'UPDATE assistant_task SET title=?,due=?,assignee=?,status=? WHERE user_id=? AND id=?',
					[after.title, after.due, after.assignee, after.status, userId, current.id]
				)
			: await executor<{ affectedRows: number }>(
					'DELETE FROM assistant_task WHERE user_id=? AND id=?',
					[userId, current.id]
				);
		if (changed.affectedRows !== 1) throw new Error('Task unavailable');
		const result = { type: 'change_task', id: current.id, operation: payload.operation };
		const receipt = await completeAction<{ affectedRows: number }>(
			[JSON.stringify(result), id, userId],
			executor
		);
		if (receipt.affectedRows !== 1) throw new Error('Task confirmation failed');
		return result;
	});

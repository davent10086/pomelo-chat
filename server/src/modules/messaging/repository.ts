import { Query, withTransaction } from '../../infrastructure/database-query';
import type { SqlQuery } from '../../shared/actor';
import { boundedInteger } from '../../shared/validation';

export const findForwardSource = (id: number) => Query<Array<{ id: number; room: string; type: 'private' | 'group'; content: string; media_type: string; recalled_at?: Date }>>(
	'SELECT id, room, type, content, media_type, recalled_at FROM message WHERE id = ? LIMIT 1', [id]);

export const lockRecallSource = (id: number, executor: SqlQuery) => executor<Array<{ sender_id: number; room: string; type: 'private' | 'group'; recalled_at?: Date; eligible: number }>>(
	'SELECT sender_id, room, type, recalled_at, (created_at >= NOW() - make_interval(secs => 120)) AS eligible FROM message WHERE id = ? FOR UPDATE', [id]);
export const retractMessage = async (id: number, executor: SqlQuery) => {
	const updated = await executor<{ affectedRows: number }>(
		'UPDATE conversation SET last_event_seq = last_event_seq + 1 WHERE id = (SELECT conversation_id FROM message WHERE id = ?)', [id]
	);
	if (updated.affectedRows !== 1) throw new Error('Missing recall conversation');
	await executor("UPDATE message SET event_seq = (SELECT last_event_seq FROM conversation WHERE id = message.conversation_id), content = '该消息已撤回', media_type = 'text', file_size = 0, file_name = NULL, recalled_at = NOW() WHERE id = ?", [id]);
	await executor('DELETE FROM message_attachment WHERE message_id = ?', [id]);
	await executor('INSERT INTO message_recall_outbox (message_id) VALUES (?) ON CONFLICT DO NOTHING', [id]);
};
export const claimNextRecall = (token: string, leaseSeconds: number) => withTransaction(async query => {
	const [pending] = await query<Array<{ message_id: number }>>(
		`SELECT message_id FROM message_recall_outbox
		 WHERE next_attempt_at <= CURRENT_TIMESTAMP(3) AND (lease_until IS NULL OR lease_until <= CURRENT_TIMESTAMP(3))
		 ORDER BY next_attempt_at, message_id LIMIT 1 FOR UPDATE SKIP LOCKED`
	);
	if (!pending) return;
	await query(
		'UPDATE message_recall_outbox SET claim_token = ?, lease_until = NOW() + make_interval(secs => ?) WHERE message_id = ?',
		[token, leaseSeconds, pending.message_id]
	);
	return pending.message_id;
});

export const renewRecallLease = (id: number, token: string, leaseSeconds: number) =>
	Query<{ affectedRows: number }>(
		`UPDATE message_recall_outbox SET lease_until = NOW() + make_interval(secs => ?)
		 WHERE message_id = ? AND claim_token = ? AND lease_until > CURRENT_TIMESTAMP(3)`,
		[leaseSeconds, id, token]
	);

export const completeRecall = (id: number, token: string) => Query<{ affectedRows: number }>(
	'DELETE FROM message_recall_outbox WHERE message_id = ? AND claim_token = ? AND lease_until > CURRENT_TIMESTAMP(3)',
	[id, token]
);

export const retryRecall = (id: number, token: string) => Query(
	`UPDATE message_recall_outbox SET
		 next_attempt_at = NOW() + make_interval(secs => LEAST(60, POW(2, attempts))),
		 attempts = LEAST(attempts + 1, 6), claim_token = NULL, lease_until = NULL
	 WHERE message_id = ? AND claim_token = ? AND lease_until > CURRENT_TIMESTAMP(3)`,
	[id, token]
);

const maxOutboxAttempts = boundedInteger('MESSAGE_OUTBOX_MAX_ATTEMPTS', 3, 1, 1000);
export const requeueFailedOutbox = (id: number): Promise<{ affectedRows: number }> => Query('UPDATE message_outbox SET failed_at = NULL, first_failure_at = NULL, attempts = 0, next_attempt_at = NOW(), claim_token = NULL, lease_until = NULL WHERE message_id = ? AND failed_at IS NOT NULL AND delivered_at IS NULL AND (lease_until IS NULL OR lease_until <= CURRENT_TIMESTAMP(3))', [id]);
export const pruneDeliveredOutbox = (days: number): Promise<unknown> => Query('DELETE FROM message_outbox WHERE ctid IN (SELECT ctid FROM message_outbox WHERE delivered_at < NOW() - make_interval(days => (?)::int) LIMIT 1000)', [days]);
export const countFailedOutbox = (): Promise<Array<{ total: number }>> => Query('SELECT COUNT(*) AS total FROM message_outbox WHERE delivered_at IS NULL AND failed_at IS NOT NULL');
const availableHeads = `SELECT o.message_id, o.failed_at FROM message_outbox o
						 WHERE o.delivered_at IS NULL AND o.next_attempt_at <= CURRENT_TIMESTAMP(3)
						 AND (o.lease_until IS NULL OR o.lease_until <= CURRENT_TIMESTAMP(3))
						 AND NOT EXISTS (
						   SELECT 1 FROM message_outbox previous
						   WHERE previous.conversation_id = o.conversation_id
						   AND previous.delivered_at IS NULL AND previous.message_id < o.message_id
						 ) ORDER BY o.next_attempt_at, o.message_id LIMIT ? FOR UPDATE SKIP LOCKED`;

// The lock, ownership change and returned rows share a single SQL statement.
export const claimOutboxRows = (token: string, leaseSeconds: number, limit: number) =>
	Query<Array<{ message_id: number; failed_at: Date | null }>>(
		`UPDATE message_outbox AS target
		 SET claim_token = ?, lease_until = NOW() + make_interval(secs => ?)
		 FROM (${availableHeads}) AS heads
		 WHERE target.message_id = heads.message_id
		 RETURNING target.message_id, target.failed_at`,
		[token, leaseSeconds, limit]
	);

export const ownsOutboxLease = async (id: number, token: string) => {
	const rows = await Query<Array<{ message_id: number }>>(
		`SELECT message_id FROM message_outbox WHERE message_id = ? AND claim_token = ?
		 AND delivered_at IS NULL AND lease_until > clock_timestamp()`, [id, token]
	);
	return rows.length === 1;
};

export const renewOutboxLease = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'UPDATE message_outbox SET lease_until = NOW() + make_interval(secs => ?) WHERE message_id = ? AND claim_token = ? AND delivered_at IS NULL AND lease_until > CURRENT_TIMESTAMP(3)',
		bindings
	);
};

export const completeOutboxClaim = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'UPDATE message_outbox SET delivered_at = NOW(), claim_token = NULL, lease_until = NULL WHERE message_id = ? AND claim_token = ? AND delivered_at IS NULL AND lease_until > CURRENT_TIMESTAMP(3)',
		bindings
	);
};

export const retryOutboxClaim = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`UPDATE message_outbox SET
				 first_failure_at = COALESCE(first_failure_at, NOW()),
				 next_attempt_at = NOW() + make_interval(secs => LEAST(8, POW(2, LEAST(attempts, 3)))),
				 attempts = LEAST(attempts + 1, ${maxOutboxAttempts}),
				 failed_at = CASE WHEN attempts + 1 >= ${maxOutboxAttempts} OR first_failure_at <= CURRENT_TIMESTAMP(3) - make_interval(secs => 10)
				     THEN COALESCE(failed_at, NOW()) ELSE failed_at END,
				 claim_token = NULL, lease_until = NULL WHERE message_id = ? AND claim_token = ?`,
		bindings
	);
};

export const ensureConversation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'INSERT INTO conversation (room, type, target_id) VALUES (?, ?, ?) ON CONFLICT (room) DO NOTHING',
		bindings
	);
};

export const lockConversationSequence = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('SELECT id, last_seq, last_event_seq FROM conversation WHERE room = ? FOR UPDATE', bindings);
};

export const insertMessage = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('INSERT INTO message SET ?', bindings);
};

export const insertMessageAttachment = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'INSERT INTO message_attachment (message_id, file_id) VALUES (?, ?)',
		bindings
	);
};

export const updateMessageFileSize = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('UPDATE message SET file_size = ? WHERE id = ?', bindings);
};

export const advanceConversation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'UPDATE conversation SET last_event_seq = last_event_seq + 1, last_seq = ?, last_message_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
		bindings
	);
};

export const incrementMessageStatistics = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'INSERT INTO message_statistics (room, total) VALUES (?, 1) ON CONFLICT (room) DO UPDATE SET total = message_statistics.total + 1',
		bindings
	);
};

export const insertMessageOutbox = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'INSERT INTO message_outbox (message_id, conversation_id) VALUES (?, ?)',
		bindings
	);
};

export const findReadCursorConversation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('SELECT id, last_seq FROM conversation WHERE room = ?', bindings);
};

export const advanceReadCursor = async (
	bindings: [number, number | string, number],
	executor: SqlQuery = Query
): Promise<void> => {
	const [conversationId, userId, sequence] = bindings;
	// Avoid FK parent locks on the hot path: an upsert can take a shared lock
	// on conversation even when the cursor already exists.
	const updated = await executor<{ affectedRows: number }>(
		'UPDATE conversation_read SET last_read_seq = GREATEST(last_read_seq, ?), updated_at = CURRENT_TIMESTAMP WHERE conversation_id = ? AND user_id = ?',
		[sequence, conversationId, userId]
	);
	if (updated.affectedRows) return;
	await executor(
		'INSERT INTO conversation_read (conversation_id, user_id, last_read_seq) VALUES (?, ?, ?) ON CONFLICT (conversation_id,user_id) DO UPDATE SET last_read_seq = GREATEST(conversation_read.last_read_seq, EXCLUDED.last_read_seq), updated_at = CURRENT_TIMESTAMP',
		bindings
	);
};

export const loadCurrentReadCursor = <T = unknown>(
	bindings: unknown, executor: SqlQuery = Query
): Promise<T> => executor<T>(
	'SELECT last_read_seq FROM conversation_read WHERE conversation_id = ? AND user_id = ? FOR UPDATE',
	bindings
);

export const markPrivateMessagesRead = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'UPDATE message SET status = 1 WHERE receiver_id = ? AND room = ? AND type = ? AND status = 0 AND room_seq <= ?',
		bindings
	);
};

export const ensureWriteConversation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'INSERT INTO conversation (room, type, target_id) VALUES (?, ?, ?) ON CONFLICT (room) DO NOTHING',
		bindings
	);
};

export const lockWriteConversation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>('SELECT id, last_seq, last_event_seq FROM conversation WHERE room = ? FOR UPDATE', bindings);
};

export const findMessageByClientId = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		`SELECT id, client_msg_id, room_seq, sender_id, receiver_id, content, room, media_type, file_size, file_name, created_at, NULL AS avatar
				 FROM message WHERE sender_id = ? AND client_msg_id = ? LIMIT 1`,
		bindings
	);
};

export const findConfirmedMessage = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		'SELECT room, content FROM message WHERE sender_id = ? AND client_msg_id = ? LIMIT 1',
		bindings
	);
};

export const lockAvailableOutboxHead = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> => {
	return executor<T>(
		// Drive from the pending range, never from the unbounded message history.
		// The predecessor check includes leased/backing-off heads to preserve room order.
		availableHeads,
		bindings
	);
};

/** Read-only preflight; locking sequence reads still happen inside the write transaction. */
export const findWriteConversation = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> =>
	executor<T>(
		`SELECT c.id, s.room AS statistics_room, EXISTS(
		     SELECT 1 FROM message WHERE sender_id = ? AND client_msg_id = ?
		 ) AS committed FROM conversation c LEFT JOIN message_statistics s ON s.room = c.room
		 WHERE c.room = ? LIMIT 1`,
		bindings
	);
export const ensureMessageStatistics = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> =>
	executor<T>(
		'INSERT INTO message_statistics (room, total) VALUES (?, 0) ON CONFLICT (room) DO NOTHING',
		bindings
	);
export const advanceConversationAndStatistics = <T = unknown>(
	bindings: unknown,
	executor: SqlQuery = Query
): Promise<T> =>
	executor<T>(
		`WITH advanced AS (UPDATE conversation SET last_event_seq=last_event_seq+1,last_seq=?,last_message_id=?,updated_at=CURRENT_TIMESTAMP WHERE id=? RETURNING room) UPDATE message_statistics SET total=total+1 FROM advanced WHERE message_statistics.room=advanced.room`,
		bindings
	);

export const loadOutboxPressure = <T = unknown>(): Promise<T> =>
	Query<T>(
		`SELECT o.conversation_id AS "conversationId", COUNT(*) AS pending,
	 GREATEST(0, EXTRACT(EPOCH FROM NOW() - MIN(m.created_at))::float8) AS "oldestSeconds"
	 FROM message_outbox o
	 JOIN message m ON m.id = o.message_id WHERE o.delivered_at IS NULL GROUP BY o.conversation_id`
	);

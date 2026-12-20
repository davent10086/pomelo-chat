// Append only. The bootstrap schema is a legacy baseline, not a second
// place to add new columns. Each DDL step may be retried after a crash.
export const versionedSchema = [
	['message_recalled_at', 'ALTER TABLE message ADD COLUMN recalled_at DATETIME NULL'],
	['v001_conversation_event', 'ALTER TABLE conversation ADD COLUMN last_event_seq BIGINT NOT NULL DEFAULT 0'],
	['v002_message_event', 'ALTER TABLE message ADD COLUMN event_seq BIGINT NOT NULL DEFAULT 0'],
	['v003_message_event_index', 'ALTER TABLE message ADD INDEX idx_message_room_event (room, type, event_seq)'],
	['v004_failure_window', 'ALTER TABLE message_outbox ADD COLUMN first_failure_at DATETIME NULL']
] as const;

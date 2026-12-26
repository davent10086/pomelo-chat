ALTER TABLE message_recall_outbox
    ADD COLUMN IF NOT EXISTS claim_token varchar(64),
    ADD COLUMN IF NOT EXISTS lease_until timestamptz(3),
    ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE INDEX IF NOT EXISTS idx_recall_outbox_due
    ON message_recall_outbox(next_attempt_at, message_id);

ALTER TABLE message_outbox ADD COLUMN IF NOT EXISTS conversation_id INTEGER;
UPDATE message_outbox o SET conversation_id=m.conversation_id
FROM message m WHERE o.message_id=m.id AND o.conversation_id IS NULL;
ALTER TABLE message_outbox ALTER COLUMN conversation_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_room_pending
    ON message_outbox(conversation_id, delivered_at, message_id);

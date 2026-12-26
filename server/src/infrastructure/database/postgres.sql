-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "message_recall_outbox" (
    "message_id" INTEGER NOT NULL,
    "claim_token" VARCHAR(64),
    "lease_until" TIMESTAMPTZ(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_recall_outbox_pkey" PRIMARY KEY ("message_id")
);

-- CreateTable
CREATE TABLE "assistant_action" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" INTEGER NOT NULL,
    "type" VARCHAR(32) NOT NULL,
    "payload" JSONB NOT NULL,
    "selection" JSONB,
    "result" JSONB,
    "status" VARCHAR(32) NOT NULL DEFAULT 'pending',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "lease_until" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_action_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_memory" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "category" VARCHAR(32) NOT NULL DEFAULT 'preference',
    "content" VARCHAR(1000) NOT NULL,
    "confirmation_id" VARCHAR(64),
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_memory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assistant_task" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "source_room" VARCHAR(255),
    "confirmation_id" VARCHAR(64),
    "source_index" INTEGER,
    "title" VARCHAR(500) NOT NULL,
    "assignee" VARCHAR(255),
    "due" VARCHAR(255),
    "status" VARCHAR(32) NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "assistant_task_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation" (
    "id" SERIAL NOT NULL,
    "room" VARCHAR(255) NOT NULL,
    "type" VARCHAR(32) NOT NULL,
    "target_id" INTEGER,
    "last_message_id" INTEGER,
    "last_event_seq" BIGINT NOT NULL DEFAULT 0,
    "last_seq" BIGINT NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_read" (
    "id" SERIAL NOT NULL,
    "conversation_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "last_read_seq" BIGINT NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_read_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "file_metadata" (
    "id" SERIAL NOT NULL,
    "owner_id" INTEGER NOT NULL,
    "file_hash" VARCHAR(128) NOT NULL,
    "ext" VARCHAR(16) NOT NULL,
    "media_type" VARCHAR(32) NOT NULL,
    "storage_path" VARCHAR(500) NOT NULL,
    "size" BIGINT NOT NULL DEFAULT 0,
    "mime" VARCHAR(128),
    "status" VARCHAR(32) NOT NULL DEFAULT 'ready',
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "file_metadata_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "username" VARCHAR(50) NOT NULL,
    "avatar" VARCHAR(255),
    "online_status" VARCHAR(32) DEFAULT 'offline',
    "remark" VARCHAR(50),
    "group_id" INTEGER,
    "room" VARCHAR(255),
    "unread_msg_count" INTEGER DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "owner_id" INTEGER,

    CONSTRAINT "friend_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "friend_group" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "username" VARCHAR(255) NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "friend_group_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_chat" (
    "id" SERIAL NOT NULL,
    "name" VARCHAR(50) NOT NULL,
    "creator_id" INTEGER NOT NULL,
    "avatar" VARCHAR(255),
    "announcement" TEXT,
    "room" VARCHAR(255),
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_chat_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_members" (
    "id" SERIAL NOT NULL,
    "group_id" INTEGER NOT NULL,
    "user_id" INTEGER NOT NULL,
    "nickname" VARCHAR(50) NOT NULL,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mcp_audit_log" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER,
    "server_name" VARCHAR(128),
    "tool" VARCHAR(255) NOT NULL,
    "event" VARCHAR(64) NOT NULL,
    "requires_confirmation" BOOLEAN NOT NULL DEFAULT false,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "status" VARCHAR(32) NOT NULL,
    "error_message" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message" (
    "recalled_at" TIMESTAMPTZ(3),
    "id" SERIAL NOT NULL,
    "conversation_id" INTEGER,
    "client_msg_id" VARCHAR(64),
    "event_seq" BIGINT NOT NULL DEFAULT 0,
    "room_seq" BIGINT NOT NULL DEFAULT 0,
    "sender_id" INTEGER NOT NULL,
    "receiver_id" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "room" VARCHAR(255) NOT NULL,
    "type" VARCHAR(32) NOT NULL,
    "media_type" VARCHAR(32) NOT NULL,
    "file_size" INTEGER DEFAULT 0,
    "status" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "file_name" VARCHAR(255),

    CONSTRAINT "message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "message_attachment" (
    "message_id" INTEGER NOT NULL,
    "file_id" INTEGER NOT NULL,

    CONSTRAINT "message_attachment_pkey" PRIMARY KEY ("message_id","file_id")
);

-- CreateTable
CREATE TABLE "message_outbox" (
    "message_id" INTEGER NOT NULL,
    "conversation_id" INTEGER NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "delivered_at" TIMESTAMPTZ(3),
    "first_failure_at" TIMESTAMPTZ(3),
    "failed_at" TIMESTAMPTZ(3),
    "claim_token" VARCHAR(36),
    "lease_until" TIMESTAMPTZ(3),

    CONSTRAINT "message_outbox_pkey" PRIMARY KEY ("message_id")
);

-- CreateTable
CREATE TABLE "message_statistics" (
    "id" SERIAL NOT NULL,
    "room" VARCHAR(255) NOT NULL,
    "total" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "message_statistics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "schema_migrations" (
    "id" VARCHAR(128) NOT NULL,
    "applied_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "schema_migrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user" (
    "id" SERIAL NOT NULL,
    "username" VARCHAR(255) NOT NULL,
    "password" VARCHAR(255) NOT NULL,
    "phone" VARCHAR(50) NOT NULL,
    "avatar" VARCHAR(255),
    "name" VARCHAR(255),
    "salt" VARCHAR(20) NOT NULL DEFAULT '',
    "signature" TEXT,
    "created_at" TIMESTAMPTZ(3) DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_recall_outbox_due" ON "message_recall_outbox"("next_attempt_at", "message_id");

-- CreateIndex
CREATE INDEX "idx_assistant_action_user" ON "assistant_action"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_assistant_memory_category" ON "assistant_memory"("user_id", "category");

-- CreateIndex
CREATE INDEX "idx_assistant_memory_user" ON "assistant_memory"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_assistant_memory_action" ON "assistant_memory"("user_id", "confirmation_id");

-- CreateIndex
CREATE INDEX "idx_assistant_task_source_room" ON "assistant_task"("user_id", "source_room");

-- CreateIndex
CREATE INDEX "idx_assistant_task_user_status" ON "assistant_task"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_assistant_task_action" ON "assistant_task"("user_id", "confirmation_id", "source_index");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_conversation_room" ON "conversation"("room");

-- CreateIndex
CREATE INDEX "idx_conversation_type_target" ON "conversation"("type", "target_id");

-- CreateIndex
CREATE INDEX "idx_conversation_updated" ON "conversation"("updated_at");

-- CreateIndex
CREATE INDEX "idx_conversation_read_user" ON "conversation_read"("user_id", "conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_conversation_read_user" ON "conversation_read"("conversation_id", "user_id");

-- CreateIndex
CREATE INDEX "idx_file_owner" ON "file_metadata"("owner_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_file_status" ON "file_metadata"("status", "updated_at");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_file_owner_hash_ext" ON "file_metadata"("owner_id", "file_hash", "ext");

-- CreateIndex
CREATE INDEX "idx_friend_group_user" ON "friend"("group_id", "user_id");

-- CreateIndex
CREATE INDEX "idx_friend_room" ON "friend"("room");

-- CreateIndex
CREATE INDEX "idx_friend_group_id" ON "friend"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_friend_owner_user" ON "friend"("owner_id", "user_id");

-- CreateIndex
CREATE INDEX "idx_friend_group_user_id" ON "friend_group"("user_id");

-- CreateIndex
CREATE INDEX "idx_creator_id" ON "group_chat"("creator_id");

-- CreateIndex
CREATE INDEX "idx_group_chat_room" ON "group_chat"("room");

-- CreateIndex
CREATE INDEX "idx_group_id" ON "group_members"("group_id");

-- CreateIndex
CREATE INDEX "idx_user_id" ON "group_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_group_members_group_user" ON "group_members"("group_id", "user_id");

-- CreateIndex
CREATE INDEX "idx_mcp_audit_server_created" ON "mcp_audit_log"("server_name", "created_at");

-- CreateIndex
CREATE INDEX "idx_mcp_audit_tool_created" ON "mcp_audit_log"("tool", "created_at");

-- CreateIndex
CREATE INDEX "idx_mcp_audit_user_created" ON "mcp_audit_log"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_message_conversation_seq" ON "message"("conversation_id", "room_seq");

-- CreateIndex
CREATE INDEX "idx_message_receiver_status" ON "message"("receiver_id", "status", "room");

-- CreateIndex
CREATE INDEX "idx_message_room_created" ON "message"("room", "created_at");

-- CreateIndex
CREATE INDEX "idx_message_room_id" ON "message"("room", "id");

-- CreateIndex
CREATE INDEX "idx_message_room_type_id" ON "message"("room", "type", "id");

-- CreateIndex
CREATE INDEX "idx_message_room_event" ON "message"("room", "type", "event_seq");

-- CreateIndex
CREATE INDEX "idx_message_room_type_seq" ON "message"("room", "type", "room_seq");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_message_client" ON "message"("sender_id", "client_msg_id");

-- CreateIndex
CREATE INDEX "idx_attachment_file" ON "message_attachment"("file_id");

-- CreateIndex
CREATE INDEX "idx_outbox_pending" ON "message_outbox"("delivered_at", "next_attempt_at");

-- CreateIndex
CREATE INDEX "idx_outbox_room_pending" ON "message_outbox"("conversation_id", "delivered_at", "message_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_message_statistics_room" ON "message_statistics"("room");

-- CreateIndex
CREATE UNIQUE INDEX "username" ON "user"("username");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_user_phone" ON "user"("phone");

-- AddForeignKey
ALTER TABLE "assistant_action" ADD CONSTRAINT "assistant_action_ibfk_1" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "assistant_task" ADD CONSTRAINT "assistant_task_ibfk_1" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "conversation_read" ADD CONSTRAINT "conversation_read_ibfk_1" FOREIGN KEY ("conversation_id") REFERENCES "conversation"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "file_metadata" ADD CONSTRAINT "file_metadata_ibfk_1" FOREIGN KEY ("owner_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "friend" ADD CONSTRAINT "friend_ibfk_1" FOREIGN KEY ("group_id") REFERENCES "friend_group"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "friend_group" ADD CONSTRAINT "friend_group_ibfk_1" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "group_chat" ADD CONSTRAINT "group_chat_ibfk_1" FOREIGN KEY ("creator_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_ibfk_1" FOREIGN KEY ("group_id") REFERENCES "group_chat"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "message" ADD CONSTRAINT "message_ibfk_1" FOREIGN KEY ("sender_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "message_attachment" ADD CONSTRAINT "message_attachment_ibfk_1" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "message_attachment" ADD CONSTRAINT "message_attachment_ibfk_2" FOREIGN KEY ("file_id") REFERENCES "file_metadata"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "message_outbox" ADD CONSTRAINT "message_outbox_ibfk_1" FOREIGN KEY ("message_id") REFERENCES "message"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "conversation" ADD CHECK ("type" IN ('private','group','assistant'));
ALTER TABLE "file_metadata" ADD CHECK ("media_type" IN ('image','video','file'));
ALTER TABLE "friend" ADD CHECK ("online_status" IN ('online','offline'));
ALTER TABLE "assistant_action" ADD CHECK ("status" IN ('pending','executing','completed','cancelled'));
ALTER TABLE "assistant_task" ADD CHECK ("status" IN ('open','completed'));
ALTER TABLE "file_metadata" ADD CHECK ("status" IN ('uploading','ready','deleted'));
ALTER TABLE "message" ADD CHECK ("type" IN ('private','group'));
ALTER TABLE "message" ADD CHECK ("media_type" IN ('text','image','video','file'));
CREATE FUNCTION touch_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW IS DISTINCT FROM OLD AND NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
   NEW.updated_at = CURRENT_TIMESTAMP;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER touch BEFORE UPDATE ON "assistant_action" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "assistant_memory" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "assistant_task" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "conversation" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "conversation_read" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "file_metadata" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "friend" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "friend_group" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "group_chat" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "group_members" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();
CREATE TRIGGER touch BEFORE UPDATE ON "message_statistics" FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

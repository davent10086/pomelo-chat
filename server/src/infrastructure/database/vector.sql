CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS message_embedding (
 message_id integer PRIMARY KEY REFERENCES message(id) ON DELETE CASCADE,
 model text NOT NULL,
 embedding vector(1024) NOT NULL
);
CREATE INDEX IF NOT EXISTS message_embedding_cosine ON message_embedding USING hnsw (embedding vector_cosine_ops);
CREATE OR REPLACE FUNCTION invalidate_message_embedding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 DELETE FROM message_embedding WHERE message_id=OLD.id;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER invalidate_embedding AFTER UPDATE OF content, media_type, recalled_at ON message
FOR EACH ROW EXECUTE FUNCTION invalidate_message_embedding();

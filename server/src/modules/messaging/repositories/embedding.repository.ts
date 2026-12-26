import { Query } from '../../../infrastructure/database-query';

export const pendingMessages = (model: string, room?: string) =>
	Query<Array<{ id: number; content: string }>>(
		`SELECT m.id,m.content FROM message m LEFT JOIN message_embedding e ON e.message_id=m.id AND e.model=?
   WHERE e.message_id IS NULL AND m.media_type='text' AND m.recalled_at IS NULL AND btrim(m.content)<>''
   ${room !== undefined ? 'AND m.room=?' : ''} ORDER BY m.id DESC LIMIT 10`,
		room !== undefined ? [model, room] : [model]
	);

export const storeEmbedding = (
	model: string,
	row: { id: number; content: string },
	vector: string
) =>
	Query(
		`INSERT INTO message_embedding(message_id,model,embedding)
   SELECT id,?,?::vector FROM message WHERE id=? AND content=? AND recalled_at IS NULL AND media_type='text' FOR SHARE
   ON CONFLICT(message_id) DO UPDATE SET model=EXCLUDED.model,embedding=EXCLUDED.embedding`,
		[model, vector, row.id, row.content]
	);

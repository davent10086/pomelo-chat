import { Query } from '../../infrastructure/database-query';

export const embeddingModel = 'qwen3.7-text-embedding';
export const vectorsEnabled = () => process.env.AI_VECTOR_SEARCH === 'true';

export async function embedTexts(input: string[], signal?: AbortSignal): Promise<string[]> {
	const key = process.env.DASHSCOPE_API_KEY || process.env.AI_API_KEY;
	if (!key || !input.length || input.length > 10)
		throw Error('Invalid Qwen embedding configuration or batch');
	const timeout = AbortSignal.timeout(10000);
	const response = await fetch('https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings', {
		method: 'POST',
		redirect: 'error',
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
		headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			model: embeddingModel,
			input: input.map(t => Array.from(t).slice(0, 2000).join('')),
			dimensions: 1024,
			encoding_format: 'float'
		})
	});
	if (!response.ok) throw Error('Qwen embeddings HTTP ' + response.status);
	const { data } = (await response.json()) as {
		data: Array<{ index: number; embedding: number[] }>;
	};
	if (data?.length !== input.length) throw Error('Incomplete embedding batch');
	return data
		.sort((a, b) => a.index - b.index)
		.map(({ embedding, index }, i) => {
			if (
				index !== i ||
				!Array.isArray(embedding) ||
				embedding.length !== 1024 ||
				!embedding.every(Number.isFinite) ||
				!embedding.some(Boolean)
			)
				throw Error('Invalid embedding');
			return JSON.stringify(embedding);
		});
}

// A single bounded batch on demand. The CLI can also backfill older history.
export async function indexBatch(room?: string, signal?: AbortSignal) {
	const rows = await Query<Array<{ id: number; content: string }>>(
		`SELECT m.id,m.content FROM message m LEFT JOIN message_embedding e ON e.message_id=m.id AND e.model=?
   WHERE e.message_id IS NULL AND m.media_type='text' AND m.recalled_at IS NULL AND btrim(m.content)<>''
   ${room !== undefined ? 'AND m.room=?' : ''} ORDER BY m.id DESC LIMIT 10`,
		room !== undefined ? [embeddingModel, room] : [embeddingModel]
	);
	if (!rows.length) return 0;
	const vectors = await embedTexts(
		rows.map(row => row.content),
		signal
	);
	for (const [i, row] of rows.entries()) {
		signal?.throwIfAborted();
		await Query(
			`INSERT INTO message_embedding(message_id,model,embedding)
   SELECT id,?,?::vector FROM message WHERE id=? AND content=? AND recalled_at IS NULL AND media_type='text' FOR SHARE
   ON CONFLICT(message_id) DO UPDATE SET model=EXCLUDED.model,embedding=EXCLUDED.embedding`,
			[embeddingModel, vectors[i], row.id, row.content]
		);
	}
	return rows.length;
}

import { pendingMessages, storeEmbedding } from './repositories/embedding.repository';

type Embed = (texts: string[], signal?: AbortSignal) => Promise<string[]>;

// CLI-only batch. Online search never reads unindexed text for embedding.
export async function indexBatch(model: string, embed: Embed, room?: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	const rows = await pendingMessages(model, room);
	if (!rows.length) return 0;
	const vectors = await embed(
		rows.map(row => row.content),
		signal
	);
	if (vectors.length !== rows.length) throw new Error('Incomplete embedding batch');
	for (const [i, row] of rows.entries()) {
		signal?.throwIfAborted();
		await storeEmbedding(model, row, vectors[i]);
	}
	return rows.length;
}

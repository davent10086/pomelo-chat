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

import { AsyncLocalStorage } from 'node:async_hooks';

export const requestUsage = new AsyncLocalStorage<{
	inputTokens: number;
	outputTokens: number;
	measuredCalls: number;
	modelCalls: number;
	cacheHits: number;
}>();

export async function measure<T>(run: () => Promise<T>) {
	const usage = { inputTokens: 0, outputTokens: 0, measuredCalls: 0, modelCalls: 0, cacheHits: 0 };
	const started = Date.now();
	const result = await requestUsage.run(usage, run);
	return { ...result, usage: { ...usage, durationMs: Date.now() - started } };
}

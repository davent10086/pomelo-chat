import { requestUsage } from './usage';
import { ChatOpenAI } from '@langchain/openai';
import { boundedInteger } from '../../shared/validation';

export const API_BASE = (
	process.env.AI_BASE_URL ||
	process.env.DEEPSEEK_BASE_URL ||
	'https://dashscope.aliyuncs.com/compatible-mode/v1'
).replace(/\/v1\/?$/, '');
export const API_KEY =
	process.env.AI_API_KEY || process.env.DASHSCOPE_API_KEY || process.env.DEEPSEEK_API_KEY || '';
export const MODEL = process.env.AI_MODEL || process.env.DEEPSEEK_MODEL || 'qwen4-max';
// Keep interactive responses within the shared latency and output budgets.
export const MODEL_OPTIONS = MODEL === 'qwen4-max' ? { enable_thinking: false } : {};
export const UPSTREAM_TIMEOUT_MS = 30000;

export const createAssistantModel = (options: { temperature: number; maxRetries?: number }) =>
	new ChatOpenAI({
		model: MODEL,
		modelKwargs: MODEL_OPTIONS,
		apiKey: API_KEY,
		timeout: UPSTREAM_TIMEOUT_MS,
		streamUsage: true,
		callbacks: [
			{
				handleLLMEnd(result) {
					const usage = requestUsage.getStore();
					if (!usage) return;
					usage.modelCalls++;
					const generation = result.generations[0]?.[0];
					const meta = (
						generation as {
							message?: { usage_metadata?: { input_tokens: number; output_tokens: number } };
						}
					)?.message?.usage_metadata;
					const tokens = result.llmOutput?.tokenUsage;
					const input = meta?.input_tokens ?? tokens?.promptTokens;
					const output = meta?.output_tokens ?? tokens?.completionTokens;
					if (Number.isFinite(input) && Number.isFinite(output) && input + output > 0) {
						usage.measuredCalls++;
						usage.inputTokens += input;
						usage.outputTokens += output;
					}
				}
			}
		],
		maxTokens: boundedInteger('AI_MAX_OUTPUT_TOKENS', 4096, 128, 32768),
		configuration: { baseURL: `${API_BASE}/v1` },
		...options
	});

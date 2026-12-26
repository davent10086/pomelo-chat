import { z } from 'zod';
import { taskChangeSchema } from './task-change';

// Model-provided evidence is only used to prepare a preview, never to authorize execution.
export const requestedActionsSchema = z
	.array(
		z.object({
			operation: z.enum([
				...taskChangeSchema.shape.operation.options,
				'create_tasks',
				'save_memory',
				'send_message'
			]),
			quote: z
				.string()
				.trim()
				.min(1)
				.max(8000)
				.describe('本轮 input 中明确请求该操作的完整原文分句，逐字引用，保留否定词。')
		})
	)
	.max(4)
	.optional()
	.describe('仅列出本轮明确请求的操作。咨询、假设、否定、仅起草或建议时不填。');

type Evidence = z.infer<typeof requestedActionsSchema>;
export type ProposalKind = NonNullable<Evidence>[number]['operation'];
export const scopeSchema = z
	.object({
		chat: z
			.enum(['none', 'current', 'selected', 'directory'])
			.describe('不查聊天、仅当前、按原文指定名称、跨会话列表'),
		names: z.array(z.string().trim().min(1).max(100)).max(5).optional(),
		includeCurrent: z.boolean().optional().describe('selected 同时对比当前会话'),
		history: z.boolean().optional().describe('读取本次助手对话上文'),
		tasks: z.boolean().optional().describe('读取个人待办'),
		memory: z.boolean().optional().describe('读取长期记忆'),
		external: z.boolean().optional().describe('使用外部只读 MCP'),
		outputs: z
			.array(
				z.enum(['draftMessage', 'replySuggestions', 'todos', 'memorySuggestion', 'taskChange'])
			)
			.max(5)
			.optional(),
		actions: requestedActionsSchema
	})
	.strict();

export type RequestScope = z.infer<typeof scopeSchema>;

// Bind each preview to the same complete user clause before and after untrusted tool results.
export function proposalKinds(input: string, declared: Evidence = [], evidence: Evidence = []) {
	const clauses = new Set([
		input.trim(),
		...input.split(/[，,。！？!?；;\n]/).map(part => part.trim())
	]);
	return new Set(
		evidence
			.filter(
				({ operation, quote }) =>
					clauses.has(quote) &&
					declared.some(item => item.operation === operation && item.quote === quote)
			)
			.map(item => item.operation)
	);
}

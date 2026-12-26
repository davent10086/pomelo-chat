import { createMiddleware, tool, ToolMessage } from 'langchain';
import { scopeSchema, type RequestScope } from './request-intent';
import {
	buildPomeloChatTools,
	executePomeloTool,
	type PomeloToolContext
} from './tools/pomelo-tools';
import { externalMcpManager } from './adapters/external-mcp';
import type { requestTools } from './request-tools';
import type { AgentPlan } from './agent-orchestrator';

export function requestScope(
	input: string,
	current: string | undefined,
	memoryEnabled: boolean,
	ctx: PomeloToolContext,
	plan: AgentPlan,
	local: ReturnType<typeof requestTools>,
	streaming: boolean,
	load: (scope: RequestScope, preload?: string) => Promise<Record<string, unknown>>
) {
	let scope: RequestScope | undefined;
	let started = false;
	const declare = tool(
		async args => {
			if (started) return '已声明，不能扩大范围。';
			started = true;
			const names = [...new Set(args.names || [])];
			const usesCurrent = args.chat === 'current' || args.includeCurrent;
			if (
				(usesCurrent && !current) ||
				(args.memory && !memoryEnabled) ||
				(args.chat === 'selected') !== !!names.length ||
				(args.includeCurrent && args.chat !== 'selected') ||
				names.some(name => !input.includes(name))
			)
				return JSON.stringify({
					isError: true,
					error: '声明与可用来源不符，未开放工具，请澄清范围。'
				});
			try {
				const selected = new Set<string>();
				if (usesCurrent && current) selected.add(current);
				const conversations = [];
				for (const name of names) {
					const page = await executePomeloTool(ctx, {
						name: 'find_conversations',
						args: { query: name }
					});
					plan.preToolTrace.push({ tool: 'find_conversations', status: 'success' });
					const rows = Array.isArray(page.conversations)
						? page.conversations.filter(row => row.name === name || row.username === name)
						: [];
					if (page.hasMore || rows.length !== 1)
						return JSON.stringify({
							isError: true,
							error: '会话不存在或名称不唯一，请用户明确会话。'
						});
					selected.add(rows[0].room);
					conversations.push({ name, room: rows[0].room });
				}
				ctx.currentRoom = usesCurrent ? current : conversations[0]?.room;
				ctx.roomScope = selected;
				const data = await load(args, usesCurrent ? current : undefined);
				const allowed = new Set<string>();
				if (args.tasks) allowed.add('search_tasks');
				if (args.memory) allowed.add('search_memory');
				if (args.chat === 'directory') allowed.add('find_conversations');
				if (args.chat !== 'none')
					for (const name of [
						'search_messages',
						'get_conversation_info',
						'read_attachment',
						'get_message_context'
					])
						allowed.add(name);
				const built = buildPomeloChatTools(ctx, {
					onDirectory:
						args.chat === 'directory'
							? rooms => rooms.forEach(room => selected.add(room))
							: undefined
				}).filter(t => allowed.has(t.name));
				const remote = args.external ? await externalMcpManager.buildTools(ctx.userId) : [];
				next = [
					...built,
					...remote,
					...(streaming && (args.outputs?.length || args.actions?.length) ? [local.prepare] : [])
				];
				scope = args;
				return JSON.stringify({
					...data,
					conversations,
					currentRoom: usesCurrent ? current : undefined,
					tools: next.map(t => t.name)
				});
			} catch {
				ctx.signal?.throwIfAborted();
				return JSON.stringify({ isError: true, error: '无法核实所请求的来源，请用户澄清。' });
			}
		},
		{
			name: 'declare_scope',
			schema: scopeSchema,
			description:
				'读取前或生成建议前一次声明所有需要的来源和输出，不能与其他工具并行。不需要读取或建议时直接回答。'
		}
	);
	type Dynamic =
		| ReturnType<typeof buildPomeloChatTools>[number]
		| Awaited<ReturnType<typeof externalMcpManager.buildTools>>[number]
		| typeof local.prepare;
	let next: Dynamic[] = [];
	// Snapshot tools at the model boundary. Sibling calls in the declaration turn cannot read.
	let active: Dynamic[] = [];
	const middleware = createMiddleware({
		name: 'RequestScope',
		wrapModelCall(req, handler) {
			active = next;
			return handler({
				...req,
				tools: [...req.tools.filter(t => !started || t.name !== 'declare_scope'), ...active]
			});
		},
		wrapToolCall(req, handler) {
			const name = req.toolCall.name;
			if (name === 'declare_scope' || name === 'update_plan') return handler(req);
			const implementation = active.find(t => t.name === name);
			if (implementation) return handler({ ...req, tool: implementation });
			return new ToolMessage({
				tool_call_id: req.toolCall.id || '',
				content: '工具未获本轮授权，请澄清范围。',
				status: 'error'
			});
		}
	});
	return { declare, middleware, getScope: () => scope };
}

import { requestScope } from './request-scope';
import { proposalKinds, type ProposalKind } from './request-intent';
import { measure } from './usage';
import { compactHistory, compactMessages, previousTurns, rankMemories } from './request-plan';
import { requestTools } from './request-tools';
import { resolveMessageRecipient } from '../social/public';
import { createAgent } from 'langchain';
import { createAssistantModel } from './model';
export { API_BASE, API_KEY, MODEL, UPSTREAM_TIMEOUT_MS } from './model';
import { MEMORY_QUERY_MAX_LENGTH } from './tools/memory-contracts';
import {
	AgentResponseSchema,
	parseAgentInvocation,
	isToolError,
	normalizeMessageContent,
	parseToolResult,
	buildToolBackedContent,
	sanitizeContent,
	normalizeStructuredResponse,
	type StructuredAgentResponse,
	type AgentResult
} from './agent-response';

import { consumeRateLimit } from '../../infrastructure/rate-counter';
import {
	RECENT_MESSAGE_LIMIT,
	runAgentOrchestrator,
	type AgentContext,
	type AgentEvent
} from './agent-orchestrator';
import { executePomeloTool, type PomeloToolContext } from './tools/pomelo-tools';

import { createPendingAction, type AgentAction } from './actions';
import { AGENT_PROMPT_VERSION, POMELO_AGENT_SYSTEM_PROMPT } from './agent-prompts';

const AGENT_RECURSION_LIMIT = 16;
export const MAX_INPUT_LENGTH = 8000;
export const MAX_CONTEXT_LENGTH = 20000;
export const MAX_ROOM_LENGTH = 128;
const RATE_LIMIT_PER_MIN = 20;

export const normalizeAgentRequest = (
	room: unknown,
	context: unknown
): { room?: string; context: AgentContext } => {
	const rawContext =
		context && typeof context === 'object' ? (context as Record<string, unknown>) : {};
	const currentChatType = rawContext.currentChatType;
	const receiverId = Number(rawContext.currentReceiverId);
	const hint = rawContext.availableRoom;
	const recentMessagesText =
		typeof rawContext.recentMessagesText === 'string'
			? rawContext.recentMessagesText.slice(-MAX_CONTEXT_LENGTH)
			: undefined;
	return {
		room: typeof room === 'string' && room.length <= MAX_ROOM_LENGTH ? room : undefined,
		context: {
			...(typeof hint === 'string' &&
			hint.length > 0 &&
			hint.length <= MAX_ROOM_LENGTH &&
			!hint.startsWith('ai_')
				? { availableRoom: hint }
				: {}),
			currentChatType:
				currentChatType === 'private' ||
				currentChatType === 'group' ||
				currentChatType === 'assistant'
					? currentChatType
					: undefined,
			currentReceiverId: Number.isFinite(receiverId) ? receiverId : undefined,
			recentMessagesText,
			memoryEnabled: rawContext.memoryEnabled !== false,
			readOnly: rawContext.readOnly === true
		}
	};
};

export const checkRateLimit = (userId: number | string): Promise<boolean> =>
	consumeRateLimit(`ai_agent_rate:${userId}`, RATE_LIMIT_PER_MIN, 60, 'local');

const buildActions = async (
	userId: number,
	result: StructuredAgentResponse,
	proposals: ReadonlySet<ProposalKind>,
	room?: string,
	context?: AgentContext
): Promise<AgentAction[]> => {
	const actions: AgentAction[] = [];

	if (result.replySuggestions.length > 0) {
		actions.push({
			type: 'reply_suggestion',
			requiresConfirmation: false,
			payload: { suggestions: result.replySuggestions.slice(0, 5) }
		});
	}

	if (result.taskChange && proposals.has(result.taskChange.operation)) {
		actions.push(await createPendingAction(userId, 'change_task', result.taskChange));
	} else if (proposals.has('create_tasks') && result.todos.length > 0) {
		try {
			actions.push(
				await createPendingAction(userId, 'create_tasks', { todos: result.todos, sourceRoom: room })
			);
		} catch (caught: unknown) {
			const err = caught instanceof Error ? caught : new Error(String(caught));
			console.error('[assistant-action] could not create task confirmation:', err.message);
		}
	}
	if (
		proposals.has('save_memory') &&
		context?.memoryEnabled !== false &&
		result.memorySuggestion?.content.trim()
	) {
		try {
			actions.push(
				await createPendingAction(userId, 'save_memory', {
					content: result.memorySuggestion.content.trim(),
					category: result.memorySuggestion.category || 'preference'
				})
			);
		} catch (caught: unknown) {
			console.error(
				'[assistant-action] could not create memory confirmation:',
				caught instanceof Error ? caught.message : String(caught)
			);
		}
	}

	if (
		proposals.has('send_message') &&
		result.draftMessage &&
		room &&
		(context?.currentChatType === 'private' || context?.currentChatType === 'group')
	) {
		try {
			const target = await resolveMessageRecipient(userId, room, context.currentChatType);
			if (
				!target ||
				(context.currentReceiverId !== undefined &&
					Number(target.receiverId) !== context.currentReceiverId)
			)
				return actions;
			actions.push(
				await createPendingAction(userId, 'send_message', {
					...target,
					content: result.draftMessage
				})
			);
		} catch (caught: unknown) {
			const err = caught instanceof Error ? caught : new Error(String(caught));
			console.error('[assistant-action] could not create message confirmation:', err.message);
		}
	}

	return actions;
};

const runAgent = async (
	userId: number,
	input: string,
	room?: string,
	context?: AgentContext,
	onEvent?: (event: AgentEvent) => void,
	signal?: AbortSignal,
	onTextDelta?: (delta: string, reset: boolean) => void
): Promise<AgentResult> => {
	if (signal?.aborted) throw new DOMException('Client disconnected', 'AbortError');
	// Explicit verbatim text is data, not an instruction for the model to rewrite.
	const exact = input
		.trim()
		.replace(/^请?(?:帮我|替我)?/, '')
		.match(/^(?:回复对方|回复他|回复她|发给对方)[，,。\s]*正文(?:严格使用|原样使用|照发)[：:](.+)$/s)?.[1]
		?.trim();
	if (room?.startsWith('ai_')) room = undefined;
	const history = context?.recentMessagesText || '';
	const readRoom = room || context?.availableRoom;
	if (
		exact &&
		room &&
		!context?.readOnly &&
		(context?.currentChatType === 'private' || context?.currentChatType === 'group')
	) {
		const prepared = {
			content: '请核对消息正文和收件人，确认后才会发送。',
			draftMessage: exact,
			todos: [],
			replySuggestions: []
		};
		const actions = await buildActions(
			userId,
			prepared,
			new Set<ProposalKind>(['send_message']),
			room,
			context
		);
		if (!actions.length) prepared.content = '未能核对收件人，请重新选择目标。';
		onTextDelta?.(prepared.content, false);
		return {
			...prepared,
			actions,
			toolTrace: actions.map(() => ({ tool: 'action:send_message', status: 'success' as const })),
			agentTrace: [],
			agentSteps: [],
			promptVersion: AGENT_PROMPT_VERSION
		};
	}
	const agentPlan = await runAgentOrchestrator({ userId, signal });
	const toolContext = {
		userId,
		signal,
		budget: { calls: 0, reviews: 0, attachments: 0 },
		seenTasks: new Set<number>(),
		reads: new Map<string, Promise<Record<string, unknown>>>()
	} satisfies PomeloToolContext;
	const model = createAssistantModel({ temperature: 0.3, maxRetries: 1 });
	const local = requestTools(agentPlan, toolContext.budget, toolContext.seenTasks);
	const access = requestScope(
		input,
		readRoom,
		context?.memoryEnabled !== false,
		toolContext,
		agentPlan,
		local,
		!!onTextDelta,
		async (scope, current) => {
			const turns =
				scope.history &&
				((!room && (!context?.currentChatType || context.currentChatType === 'assistant')) ||
					scope.chat === 'current' ||
					scope.includeCurrent)
					? history
					: '';
			const previous = previousTurns(turns, input);
			const preparing =
				current && room
					? runAgentOrchestrator({ userId, room: current, toolContext, onEvent, signal })
					: undefined;
			const recall = async () => {
				let memoryContext: Record<string, unknown> = { memories: [] };
				if (scope.memory) {
					const started = Date.now();
					onEvent?.({ type: 'tool_started', agent: 'main_agent', tool: 'search_memory' });
					let status: 'success' | 'error' = 'success';
					try {
						memoryContext = await executePomeloTool(toolContext, {
							name: 'search_memory',
							args: { query: input.trim().slice(0, MEMORY_QUERY_MAX_LENGTH), limit: 8 }
						});
						if (
							previous &&
							Array.isArray(memoryContext.memories) &&
							!memoryContext.memories.length
						) {
							const recent = await executePomeloTool(toolContext, {
								name: 'search_memory',
								args: { limit: 20 }
							});
							if (Array.isArray(recent.memories))
								memoryContext = { memories: rankMemories(recent.memories, input, previous) };
						}
					} catch {
						signal?.throwIfAborted();
						// Memory is optional; a database or legacy-schema failure must not block chat.
						status = 'error';
					} finally {
						agentPlan.preToolTrace.push({ tool: 'search_memory', status });
						onEvent?.({
							type: 'tool_completed',
							agent: 'main_agent',
							tool: 'search_memory',
							status,
							durationMs: Date.now() - started
						});
					}
				}
				return memoryContext;
			};
			const [loaded, memoryContext] = await Promise.all([preparing, recall()]);
			if (loaded) {
				agentPlan.observations = loaded.observations;
				agentPlan.preToolTrace.push(...loaded.preToolTrace);
				agentPlan.agentSteps.push(...loaded.agentSteps.slice(1));
				agentPlan.agentTrace = loaded.agentTrace;
			}
			const recent = (
				agentPlan.observations.chatContext as
					| { messages?: Array<{ type: string; content: string }> }
					| undefined
			)?.messages;
			const shortened = recent && compactMessages(recent, input);
			if (shortened)
				agentPlan.observations.partialText =
					'长消息已节选，缺少关键信息时按消息 ID 查前后文或关键词补查。';
			else if (
				recent &&
				recent.length < RECENT_MESSAGE_LIMIT &&
				recent.every(row => row.type === 'text')
			)
				agentPlan.observations.completeRoomText = true;
			return {
				recentMessagesText: compactHistory(turns, input),
				memoryContext,
				orchestratorObservations: agentPlan.observations
			};
		}
	);
	const agent = createAgent({
		model,
		tools: context?.readOnly ? [] : [access.declare, local.update],
		middleware: context?.readOnly ? [] : [access.middleware],
		...(onTextDelta ? {} : { responseFormat: AgentResponseSchema }),
		systemPrompt: onTextDelta
			? `${POMELO_AGENT_SYSTEM_PROMPT}\n流式回复仅输出自然语言。需要草稿、待办、修改、回复建议或记忆建议时，必须在最终回答前调用 prepare_response 一次；没有该工具时仅回答问题。`
			: POMELO_AGENT_SYSTEM_PROMPT
	});

	const agentInput = {
		messages: [
			{
				role: 'user',
				content: JSON.stringify({
					input,
					context: {
						hasOpenRoom: !!readRoom,
						hasHistory: !!history,
						memoryEnabled: context?.memoryEnabled !== false,
						...(context?.readOnly
							? { readOnly: true, recentMessagesText: compactHistory(history, input) }
							: {})
					},
					today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()),
					promptVersion: AGENT_PROMPT_VERSION
				})
			}
		]
	};
	let rawResult: unknown;
	if (onTextDelta) {
		const run = await agent.streamEvents(agentInput, {
			version: 'v3',
			signal,
			recursionLimit: AGENT_RECURSION_LIMIT
		});
		const streamMessages = async () => {
			let sentMessage = false;
			for await (const message of run.messages) {
				let firstDelta = true;
				for await (const delta of message.text) {
					if (signal?.aborted) throw new DOMException('Client disconnected', 'AbortError');
					if (delta) {
						onTextDelta(delta, sentMessage && firstDelta);
						firstDelta = false;
						sentMessage = true;
					}
				}
			}
		};
		const streamTools = async () => {
			const pending: Promise<void>[] = [];
			for await (const call of run.toolCalls) {
				if (call.name.startsWith('extract-')) continue;
				const startedAt = Date.now();
				onEvent?.({ type: 'tool_started', agent: 'main_agent', tool: call.name });
				pending.push(
					(async () => {
						try {
							const status = await call.status;
							const output =
								status === 'finished' ? await call.output.catch(() => undefined) : undefined;
							const success =
								status === 'finished' &&
								output !== undefined &&
								!isToolError(output) &&
								!isToolError(parseToolResult(output));
							onEvent?.({
								type: 'tool_completed',
								agent: 'main_agent',
								tool: call.name,
								status: success ? 'success' : 'error',
								durationMs: Date.now() - startedAt
							});
						} catch {
							onEvent?.({
								type: 'tool_completed',
								agent: 'main_agent',
								tool: call.name,
								status: 'error',
								durationMs: Date.now() - startedAt
							});
						}
					})()
				);
			}
			await Promise.all(pending);
		};
		await Promise.all([streamMessages(), streamTools()]);
		rawResult = await run.output;
	} else {
		rawResult = await agent.invoke(agentInput, { signal, recursionLimit: AGENT_RECURSION_LIMIT });
	}
	const result = parseAgentInvocation(rawResult);
	const messages = Array.isArray(result?.messages) ? result.messages : [];
	const lastAiMessage = [...messages]
		.reverse()
		.find(item => item?._getType?.() === 'ai' && normalizeMessageContent(item.content));
	const fallbackContent = sanitizeContent(
		normalizeMessageContent(lastAiMessage?.content) || '我暂时没有得到有效结果。'
	);
	const prepared = local.getPrepared();
	const structuredValue = onTextDelta
		? { ...prepared, content: fallbackContent }
		: result?.structuredResponse;
	const scope = access.getScope();
	const proposals = proposalKinds(input, scope?.actions, structuredValue?.requestedActions);
	const structured = normalizeStructuredResponse(structuredValue, fallbackContent);
	const outputs = scope?.outputs || [];
	const allowProposals = !!scope && !context?.readOnly;
	if (!outputs.includes('replySuggestions') && !context?.readOnly) structured.replySuggestions = [];
	if (!outputs.includes('draftMessage') && !proposals.has('send_message'))
		structured.draftMessage = undefined;
	if (!outputs.includes('todos') && !proposals.has('create_tasks')) structured.todos = [];
	if (!proposals.has('save_memory') || context?.memoryEnabled === false)
		structured.memorySuggestion = undefined;
	if (!allowProposals) structured.taskChange = undefined;
	if (structured.taskChange) {
		structured.todos = [];
		const { id, operation } = structured.taskChange;
		if (!toolContext.seenTasks.has(id) || !proposals.has(operation)) {
			structured.taskChange = undefined;
			structured.content += '\n未能核对目标待办，请明确待办名称和要做的修改。';
		}
	}
	const toolOutputs = messages
		.filter(item => item?._getType?.() === 'tool')
		.map(item => ({
			name: String(item.name || item.tool_call_id || 'tool'),
			content: item.content
		}))
		.filter(item => item.name.startsWith('mcp_'));
	const toolTrace = messages
		.filter(item => item?._getType?.() === 'tool')
		.map(item => ({
			name: String(item.name || item.tool_call_id || 'tool'),
			status: isToolError(parseToolResult(item.content)) ? ('error' as const) : ('success' as const)
		}))
		.filter(item => !/^extract-\d+$/.test(String(item.name)))
		.map(item => ({ tool: item.name, status: item.status }));

	const actions = allowProposals
		? await buildActions(userId, structured, proposals, room, context)
		: [];
	return {
		...structured,
		content: buildToolBackedContent(structured.content, toolOutputs),
		actions,
		toolTrace: [
			...toolTrace.flatMap(item =>
				item.tool === 'declare_scope' ? [item, ...agentPlan.preToolTrace] : [item]
			),
			...actions
				.filter(action => action.requiresConfirmation)
				.map(action => ({ tool: `action:${action.type}`, status: 'success' as const }))
		],
		agentTrace: agentPlan.agentTrace,
		agentSteps: agentPlan.agentSteps,
		promptVersion: AGENT_PROMPT_VERSION
	};
};

export const runLangChainAgent = (...args: Parameters<typeof runAgent>) =>
	measure(() => runAgent(...args));

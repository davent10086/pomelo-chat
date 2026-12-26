import { executePomeloTool, type PomeloToolContext } from './tools/pomelo-tools';

export const RECENT_MESSAGE_LIMIT = 20;

export interface AgentContext {
	/** Default for authorized reads only. Never a send target or automatic preload. */
	availableRoom?: string;
	currentChatType?: 'private' | 'group' | 'assistant';
	currentReceiverId?: number;
	recentMessagesText?: string;
	memoryEnabled?: boolean;
	/** Text-only assistance cannot call model tools or create confirmation proposals. */
	readOnly?: boolean;
}

export interface AgentStep {
	agent: string;
	role: 'coordinator' | 'context';
	status: 'planned' | 'success' | 'skipped' | 'error';
	detail?: string;
	tools?: string[];
	durationMs?: number;
}

export interface AgentPlan {
	agentTrace: string[];
	agentSteps: AgentStep[];
	observations: Record<string, unknown>;
	preToolTrace: Array<{ tool: string; status: 'success' | 'error' }>;
}

export interface AgentEvent {
	type: 'agent_started' | 'agent_completed' | 'tool_started' | 'tool_completed';
	agent?: string;
	tool?: string;
	status?: 'success' | 'error';
	detail?: string;
	durationMs?: number;
}

// Preload only the explicitly attached room. The model chooses all other work.
export const runAgentOrchestrator = async ({
	userId,
	room,
	toolContext,
	onEvent,
	signal
}: {
	userId: number;
	room?: string;
	toolContext?: PomeloToolContext;
	onEvent?: (event: AgentEvent) => void;
	signal?: AbortSignal;
}): Promise<AgentPlan> => {
	toolContext ??= { userId, currentRoom: room, signal };
	const steps: AgentStep[] = [
		{
			agent: 'coordinator_agent',
			role: 'coordinator',
			status: 'planned'
		}
	];
	if (room)
		steps.push({
			agent: 'chat_context_agent',
			role: 'context',
			status: 'planned',
			tools: ['get_recent_messages']
		});
	const observations: Record<string, unknown> = {};
	const preToolTrace: AgentPlan['preToolTrace'] = [];
	const coordinatorStartedAt = Date.now();
	onEvent?.({ type: 'agent_started', agent: 'coordinator_agent' });

	if (room) {
		const step = steps[1];
		const agent = step.agent;
		const tool = 'get_recent_messages';
		const started = Date.now();
		onEvent?.({ type: 'agent_started', agent });
		onEvent?.({ type: 'tool_started', agent, tool });
		try {
			const result = await executePomeloTool(toolContext, {
				name: tool,
				args: { room, limit: RECENT_MESSAGE_LIMIT }
			});
			observations.chatContext = result;
			step.status = 'success';
			step.detail =
				'Loaded ' +
				(Array.isArray(result.messages) ? result.messages.length : 0) +
				' visible messages.';
		} catch {
			signal?.throwIfAborted();
			step.status = 'error';
			step.detail = 'Could not load recent messages.';
		}
		signal?.throwIfAborted();
		step.durationMs = Date.now() - started;
		preToolTrace.push({ tool, status: step.status });
		const event = { agent, status: step.status, detail: step.detail, durationMs: step.durationMs };
		onEvent?.({ type: 'tool_completed', tool, ...event });
		onEvent?.({ type: 'agent_completed', ...event });
	}
	steps[0].status = 'success';
	steps[0].durationMs = Date.now() - coordinatorStartedAt;
	onEvent?.({
		type: 'agent_completed',
		agent: steps[0].agent,
		status: 'success',
		durationMs: steps[0].durationMs
	});

	return {
		agentTrace: steps.map(item => item.agent),
		agentSteps: steps,
		observations,
		preToolTrace
	};
};

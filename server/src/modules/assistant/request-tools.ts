import { tool } from 'langchain';
import { z } from 'zod';
import { AgentResponseSchema } from './agent-response';
import type { AgentPlan } from './agent-orchestrator';

const proposal = AgentResponseSchema.omit({ content: true });
const planSchema = z.object({
	steps: z
		.array(
			z.object({
				label: z.string().trim().min(1).max(60),
				status: z.enum(['planned', 'success', 'skipped', 'error'])
			})
		)
		.min(1)
		.max(6)
});

// These tools only update the current invocation. Neither is exposed over MCP.
export function requestTools(plan: AgentPlan, budget: { calls: number }, seenTasks: Set<number>) {
	let prepared: z.infer<typeof proposal> | undefined;
	let revisions = 0;
	const initial = plan.agentSteps.length;
	const update = tool(
		async ({ steps }) => {
			if (++revisions > 3) return '计划更新已达上限，汇报已有结果及未覆盖部分。';
			plan.agentSteps.splice(
				initial,
				plan.agentSteps.length - initial,
				...steps.map(({ label, status }, index) => ({
					agent: index + 1 + '. ' + label,
					role: 'coordinator' as const,
					status
				}))
			);
			return JSON.stringify({
				remainingReads: Math.max(0, 10 - budget.calls),
				pending: steps.filter(step => step.status === 'planned').map(step => step.label),
				incomplete: steps
					.filter(step => step.status === 'error' || step.status === 'skipped')
					.map(step => step.label)
			});
		},
		{
			name: 'update_plan',
			schema: planSchema,
			description:
				'仅复杂任务（普通查询、跨会话批查无需计划）记录或修订本轮计划，最多三次。提交完整步骤和状态，仅简短任务名称，不含推理过程或私人内容。'
		}
	);
	const prepare = tool(
		async fields => {
			if (fields.taskChange && !seenTasks.has(fields.taskChange.id))
				return '目标未核实，请先用 search_tasks 查询并核对，无法确定时询问用户。';
			if (prepared) return '本轮已提交建议，不重复提交。';
			prepared = fields;
			return '已生成建议，尚未执行任何操作。请用自然语言回答。';
		},
		{
			name: 'prepare_response',
			schema: proposal,
			description:
				'仅生成本轮草稿、回复建议、待办或记忆建议，不执行操作。在查证后、最终回复前一次提交。'
		}
	);
	return { update, prepare, getPrepared: () => prepared };
}

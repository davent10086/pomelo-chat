import type { AgentAction } from '@/hooks/useAiAssistant';

function describe(value: unknown) {
	const task = value as Record<string, unknown>;
	return [
		'#' + task.id,
		task.title,
		task.assignee,
		task.due,
		task.status === 'completed' ? '已完成' : '进行中'
	]
		.filter(Boolean)
		.join(' · ');
}
export const changeLabel = (action: AgentAction) =>
	action.payload.operation === 'delete' ? '确认删除' : '确认修改';
export default function TaskChange({ action }: { action: AgentAction }) {
	return (
		<>
			<p>原待办 · {describe(action.payload.before)}</p>
			{action.payload.after ? (
				<p>改为 · {describe(action.payload.after)}</p>
			) : (
				<strong>确认后将删除这条待办。</strong>
			)}
		</>
	);
}

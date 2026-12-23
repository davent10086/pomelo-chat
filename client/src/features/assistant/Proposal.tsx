import TaskChange, { changeLabel } from './TaskChange';
import { forwardRef, useImperativeHandle, useEffect, useState } from 'react';
import type { AgentAction, ActionStatus } from '@/hooks/useAiAssistant';
import useShowMessage from '@/hooks/useShowMessage';
import { RequestScope } from '@/utils/request-scope';
import { useAssistantActions } from './useAssistantActions';
import { ActionControls } from './ActionControls';

export interface ProposalHandle {
	respond(text: string): boolean;
}

const Proposal = forwardRef<
	ProposalHandle,
	{ action: AgentAction; target: string; latest: boolean }
>(function Proposal({ action, target, latest }, ref) {
	const [request] = useState(() => new RequestScope());
	const actions = useAssistantActions(request, useShowMessage());
	const [state, setState] = useState<Pick<ActionStatus, 'status' | 'retryable'>>({
		status: action.status || 'pending'
	});
	const [uncertain, setUncertain] = useState(false);
	useEffect(() => {
		request.resume();
		return () => request.dispose();
	}, [request]);
	const changing = action.type === 'change_task';
	const sending = action.type === 'send_message';
	const todos = Array.isArray(action.payload.todos) ? action.payload.todos : [];
	const run = async (op: 'confirm' | 'cancel' | 'query') => {
		if (op === 'confirm') setState({ status: 'executing' });
		const result = await actions.run(action, op, setState);
		setUncertain(!result);
	};
	const confirmLabel = changing ? changeLabel(action) : sending ? '确认发送' : '确认保存';
	const ready = latest && !actions.pendingActionId && !uncertain && state.status === 'pending';
	useImperativeHandle(ref, () => ({
		respond(text) {
			if (!ready || (text !== confirmLabel && text !== '取消')) return false;
			void run(text === '取消' ? 'cancel' : 'confirm');
			return true;
		}
	}));
	return (
		<section className="assistant-proposal" aria-label={sending ? '发送预览' : '待办预览'}>
			<strong>{changing ? '变更个人待办' : sending ? '发送给 ' + target : '保存到我的待办'}</strong>
			{changing ? (
				<TaskChange action={action} />
			) : sending ? (
				<p>{String(action.payload.content)}</p>
			) : (
				<ul>
					{todos.map((todo, i) => (
						<li key={i}>
							{todo.title}
							{todo.due ? ' · ' + todo.due : ''}
							{todo.assignee ? ' · ' + todo.assignee : ''}
						</li>
					))}
				</ul>
			)}
			<ActionControls
				status={uncertain ? 'executing' : state.status}
				retryable={state.retryable}
				busy={!!actions.pendingActionId}
				showStatus
				compact
				executingLabel={uncertain ? '结果待核实' : '正在处理…'}
				confirmLabel={confirmLabel}
				onConfirm={() => void run('confirm')}
				onCancel={() => void run('cancel')}
				onQuery={() => void run('query')}
			/>
			{ready && <small>也可以回复“{confirmLabel}”或“取消”</small>}
		</section>
	);
});
export default Proposal;

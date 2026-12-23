import type { AgentEvent } from '@/hooks/useAiAssistant';
import styles from './style.module.less';

const labels = new Map(Object.entries({
	get_recent_messages: '正在读取最近消息',
	find_conversations:'正在查找会话',
	get_conversation_info:'正在核对会话资料',
	search_tasks:'正在核对待办',
	read_attachment:'正在读取附件',
	search_messages: '正在查找聊天记录',
	get_message_context: '正在查看消息上下文',
	list_my_tasks: '正在查看待办',
	search_contacts: '正在查找联系人',
	search_groups: '正在查找群聊',
	extract_todos: '正在整理待办',
	suggest_replies: '正在准备回复建议',
	search_memory: '正在查找已保存的记忆',
	metadata: '正在整理建议和待确认事项'
}));

// Keep one entry per invocation, including overlapping calls to the same tool.
export function updateActivity(active: string[], event: AgentEvent): string[] {
	const name = event.tool || (event.agent === 'metadata' ? 'metadata' : '');
	if (!name) return active;
	if (event.type === 'tool_started' || event.type === 'agent_started') return [...active, name];
	const index = active.indexOf(name);
	return index < 0 ? active : active.filter((_, i) => i !== index);
}

export default function AssistantActivity({ active, hasText }: { active: string[]; hasText: boolean }) {
	if (!active.length && hasText) return null;
	const name = active[active.length - 1];
	const label = !name ? '正在准备回答' : labels.get(name) ||
		(name.startsWith('mcp_') ? '正在调用外部工具' : '正在处理请求');
	return <span role="status" aria-atomic="true" className={styles.status} data-after-text={hasText}>
		<span aria-hidden="true"><i /><i /><i /></span>
		{label}{active.length > 1 && '（' + active.length + ' 项并行）'}
	</span>;
}

import { Button } from 'antd';
import type { ActionStatus } from '@/hooks/useAiAssistant';
import styles from './index.module.less';

export const actionStatusLabels: Record<ActionStatus['status'], string> = {
	pending: '待确认',
	executing: '执行中',
	completed: '已完成',
	cancelled: '已取消',
	expired: '已过期'
};

interface ActionControlsProps {
	status: ActionStatus['status'];
	busy: boolean;
	confirmLabel: string;
	executingLabel?: string;
	queryLabel?: string;
	canConfirm?: boolean;
	retryable?: boolean;
	showStatus?: boolean;
	compact?: boolean;
	onConfirm: () => void;
	onCancel: () => void;
	onQuery: () => void;
}

export const ActionControls = ({
	status,
	busy,
	confirmLabel,
	executingLabel = '正在执行，请稍候…',
	queryLabel = '查询结果',
	canConfirm = true,
	retryable = false,
	showStatus = false,
	compact = false,
	onConfirm,
	onCancel,
	onQuery
}: ActionControlsProps) => {
	if (status === 'completed' || status === 'cancelled' || status === 'expired')
		return showStatus ? <div className={styles.actionControls} role="status">{actionStatusLabels[status]}</div> : null;
	if (status === 'executing') return <div className={styles.actionControls}>
		<span role="status">{executingLabel}</span>
		<Button size="small" onClick={onQuery} disabled={busy}>查询进度</Button>
		{retryable && <Button size="small" onClick={onConfirm} disabled={busy}>重试执行</Button>}
	</div>;
	return (
	<div className={styles.actionControls}>
		{showStatus && <span>{actionStatusLabels[status]}</span>}
		<Button
			size="small"
			type="primary"
			disabled={busy || status !== 'pending' || !canConfirm}
			loading={busy}
			onClick={onConfirm}
		>
			{confirmLabel}
		</Button>
		{!compact && <Button size="small" onClick={onQuery} disabled={busy}>{queryLabel}</Button>}
		<Button size="small" disabled={busy || status !== 'pending'} onClick={onCancel}>
			取消
		</Button>
	</div>
	);
};

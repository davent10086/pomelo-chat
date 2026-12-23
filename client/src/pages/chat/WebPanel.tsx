import { IconButton } from '@/shared/ui/IconButton';
import { useState, useEffect, type ReactNode } from 'react';
import { CloseOutlined, RobotOutlined, SearchOutlined, InfoCircleOutlined } from '@ant-design/icons';
import type { IMessageListItem } from '@/components/ChatTool/type';
import type { IMessageItem } from '@/components/MessageShow/type';
import MessageSearch from './MessageSearch';
import WebDetails from './WebDetails';
import styles from './WebPanel.module.less';

const tools = {
	assistant: { name: '柚子助手', icon: <RobotOutlined /> },
	review: { name: '回顾', icon: null },
	search: { name: '搜索', icon: <SearchOutlined /> },
	details: { name: '会话详情', icon: <InfoCircleOutlined /> }
};
type Tool = keyof typeof tools;

export function AssistantButton({ active, toggle }: { active: boolean; toggle: () => void }) {
	return (
		<button
			type="button"
			aria-expanded={active}
			aria-label="打开柚子助手"
			title="柚子助手"
			className={styles.reviewButton}
			onClick={toggle}
		>
			<RobotOutlined />
			<span>柚子助手</span>
		</button>
	);
}

export function WebPanel({
	active,
	select,
	workspace,
	review,
	chat,
	messages,
	onLocate
}: {
	active?: Tool;
	select: (value?: Tool) => void;
	workspace: ReactNode;
	review: ReactNode;
	chat: IMessageListItem;
	messages: IMessageItem[];
	onLocate: (id: number) => void;
}) {
	const [started, setStarted] = useState(false);
	useEffect(() => {
		if (active === 'assistant') setStarted(true);
	}, [active]);
	const [visited, setVisited] = useState(false);
	useEffect(() => {
		if (active === 'review') setVisited(true);
	}, [active]);
	const close = () => select(undefined);
	useEffect(() => {
		if (!active) return;
		const escape = (event: KeyboardEvent) => {
			if (
				event.key === 'Escape' &&
				!event.defaultPrevented &&
				!document.querySelector('.ant-select-open,.ant-modal-wrap:not([style*="display: none"])')
			)
				select(undefined);
		};
		window.addEventListener('keydown', escape);
		return () => window.removeEventListener('keydown', escape);
	}, [active, select]);
	return (
		<section className={styles.panel} hidden={!active} aria-label="会话工具">
			{active && (
				<header>
					{(Object.keys(tools) as Tool[]).map(key => (
						<button
							key={key}
							aria-label={key === 'review' ? '帮我跟上' : undefined}
							aria-pressed={active === key}
							onClick={() => select(key)}
						>
							{tools[key].icon}
							{key === 'details' ? '资料' : tools[key].name}
						</button>
					))}
					<IconButton label={'关闭' + tools[active].name} onClick={close}>
						<CloseOutlined />
					</IconButton>
				</header>
			)}
			<div className={styles.body} data-tool={active}>
				<div className={styles.workspace} hidden={active !== 'assistant'}>
					{(active === 'assistant' || started) && workspace}
				</div>
				<div hidden={active !== 'review'}>{(active === 'review' || visited) && review}</div>
				{active === 'details' && <WebDetails inline chat={chat} messages={messages} close={close} />}
				{active === 'search' && (
					<MessageSearch
						inline
						room={chat.room}
						type={chat.receiver_username ? 'private' : 'group'}
						messages={messages}
						onLocate={onLocate}
						onClose={close}
					/>
				)}
			</div>
		</section>
	);
}

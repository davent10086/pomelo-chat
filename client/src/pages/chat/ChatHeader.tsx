import type { ReactNode, Ref } from 'react';
import { ArrowLeftOutlined, MoreOutlined, SearchOutlined } from '@ant-design/icons';
import { IconButton } from '@/shared/ui/IconButton';
import ImageLoad from '@/components/ImageLoad';
import type { IMessageListItem } from '@/components/ChatTool/type';
import { usePlatform } from '@/platform';
import type { useNormalConversation } from './useNormalConversation';
import { AssistantButton } from './WebPanel';
import styles from './index.module.less';

interface Props {
	curChatInfo: IMessageListItem;
	normal: Pick<ReturnType<typeof useNormalConversation>, 'panel' | 'setPanel' | 'searchOpen' | 'toggleSearch'>;
	assistantSelected: boolean;
	agentPanelOpen: boolean;
	onToggleAssistant: () => void;
	onBack: () => void;
	review: ReactNode;
	setCallSlot: Ref<HTMLDivElement>;
	setSummarySlot: Ref<HTMLDivElement>;
}

export function ChatHeader({
	curChatInfo,
	normal,
	assistantSelected,
	agentPanelOpen,
	onToggleAssistant,
	onBack,
	review,
	setCallSlot,
	setSummarySlot
}: Props) {
	const { web } = usePlatform();
	return (
		<div className={styles.chat_receiver}>
			<IconButton className={styles.mobileBack} label="会话列表" onClick={onBack}>
				<ArrowLeftOutlined />
			</IconButton>
			<ImageLoad src={curChatInfo.avatar} className={styles.webAvatar} />
			<span className={styles.receiverName}>
				{curChatInfo.name}
				<small>
					{assistantSelected
						? '独立对话'
						: !curChatInfo.receiver_username
							? '群聊'
							: '@' + curChatInfo.receiver_username}
				</small>
			</span>
			{web && !assistantSelected ? (
				<AssistantButton
					active={normal.panel === 'assistant'}
					toggle={() => normal.setPanel(normal.panel === 'assistant' ? undefined : 'assistant')}
				/>
			) : (
				!web && review
			)}
			{web && !assistantSelected && <div className={styles.callSlot} ref={setCallSlot} />}
			<div className={styles.headerSummary} ref={setSummarySlot} />
			{!assistantSelected && (
				<IconButton
					className={styles.searchToggle}
					label="搜索聊天记录"
					aria-expanded={normal.searchOpen}
					onClick={normal.toggleSearch}
				>
					<SearchOutlined />
				</IconButton>
			)}
			{!assistantSelected && (
				<IconButton
					className={web ? 'webIcon' : styles.searchToggle}
					label="会话详情"
					aria-expanded={normal.panel === 'details'}
					onClick={() => normal.setPanel(normal.panel === 'details' ? undefined : 'details')}
				>
					<MoreOutlined />
				</IconButton>
			)}
			{assistantSelected && (
				<button
					type="button"
					className={styles.agentPanelToggle}
					onClick={onToggleAssistant}
					aria-expanded={agentPanelOpen}
				>
					{agentPanelOpen ? '收起助手工具' : '打开助手工具'}
				</button>
			)}
		</div>
	);
}

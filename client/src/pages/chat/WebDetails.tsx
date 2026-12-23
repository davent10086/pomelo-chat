import { useEffect, useState } from 'react';
import { CloseOutlined } from '@ant-design/icons';
import { Drawer, Grid } from 'antd';
import ImageLoad from '@/components/ImageLoad';
import type { IMessageListItem } from '@/components/ChatTool/type';
import type { IMessageItem } from '@/components/MessageShow/type';
import type { IGroupChatInfo } from '@/components/CreateGroupChatModal/type';
import { readConversationPreferences } from '@/utils/conversation-preferences';
import ChatFiles from '../files';
import { getGroupChatInfo } from '../address-book/api';
import styles from './index.module.less';

export default function WebDetails({ chat, messages, close, inline }: {
	chat: IMessageListItem; messages: IMessageItem[]; close: () => void; inline?: boolean;
}) {
	const wide = Grid.useBreakpoint().xl;
	const [group, setGroup] = useState<IGroupChatInfo>();
	const [error, setError] = useState(false);
	useEffect(() => {
		if (chat.receiver_username) return;
		const controller = new AbortController();
		void getGroupChatInfo(chat.receiver_id, controller.signal).then(result => {
			if (result.code !== 200) throw new Error();
			setGroup(result.data);
		}).catch(() => { if (!controller.signal.aborted) setError(true); });
		return () => controller.abort();
	}, [chat.receiver_id, chat.receiver_username]);
	const hidden = new Set(readConversationPreferences(chat.room).hiddenMessageIds);
	const links = [...new Set(messages.flatMap(message => message.type === 'text' && !message.recalled && !hidden.has(message.id || 0)
		? message.content.match(/https?:\/\/[^\s<>"'，。！？）]+/gi) || [] : []))];
	const content = <>
		<div className={styles.identity}>
			<ImageLoad src={chat.avatar} /><strong>{chat.name}</strong>
			{chat.receiver_username && <span>@{chat.receiver_username}</span>}
		</div>
		{!chat.receiver_username && <details>
			<summary>群成员 {group?.members.length}</summary>
			{error ? '群资料加载失败' : !group ? '加载中…' : group.members.map(member =>
				<p key={member.user_id}><ImageLoad src={member.avatar} />{member.nickname || member.name}</p>)}
		</details>}
		<details><summary>已加载消息中的链接 · {links.length}</summary>
			{links.map(url => <a key={url} href={url} target="_blank" rel="noreferrer">{url}</a>)}
		</details>
		<ChatFiles conversation={chat} />
	</>;
	if (inline) return <div className={styles.details}>{content}</div>;
	if (!wide) return <Drawer title="会话详情" open onClose={close} width={350} rootClassName={styles.details}>{content}</Drawer>;
	return <aside aria-label="会话详情" className={`${styles.details} ${styles.detailColumn}`}>
		<header><button className={styles.searchToggle} aria-label="关闭会话详情" onClick={close}><CloseOutlined /></button>会话详情</header>
		{content}
	</aside>;
}

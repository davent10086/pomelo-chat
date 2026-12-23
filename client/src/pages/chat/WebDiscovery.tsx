import { Button, Input, Modal } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FileOutlined, SearchOutlined } from '@ant-design/icons';
import type { IMessageListItem } from '@/components/ChatTool/type';
import { readConversationPreferences, writeConversationPreferences } from '@/utils/conversation-preferences';
import { searchMessages, type SearchPage } from '@/services/message-search';
import styles from './WebDiscovery.module.less';

export function FolderEditor({ chat, folders, close }: {
	chat: IMessageListItem; folders: string[]; close(): void;
}) {
	const [value, setValue] = useState(readConversationPreferences(chat.room).folder || '');
	const save = (folder: string) => {
		writeConversationPreferences(chat.room, { folder: folder.trim() || undefined });
		close();
	};
	return <Modal title={'整理会话 · ' + chat.name} open onCancel={close} onOk={() => save(value)}
		okText="保存" okButtonProps={{ disabled: !value.trim() }} width={380}>
		<Input placeholder="输入文件夹名称" maxLength={16} value={value} onChange={e => setValue(e.target.value)} />
		<div className={styles.folders}>
			{folders.map(folder => <Button key={folder} onClick={() => setValue(folder)}>{folder}</Button>)}
			<Button type="text" onClick={() => save('')}>移出文件夹</Button>
		</div>
	</Modal>;
}

export function SearchResults({ query, chats, locate }: {
	query: string; chats: IMessageListItem[]; locate(chat: IMessageListItem, id: number): void;
}) {
	const [results, setResults] = useState<SearchPage>();
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const active = useRef<AbortController>();
	const load = useCallback(async (beforeId?: number) => {
		active.current?.abort();
		const controller = new AbortController();
		active.current = controller;
		setLoading(true);
		setError('');
		try {
			const page = await searchMessages({ scope: 'all', query, beforeId }, controller.signal);
			if (controller.signal.aborted) return;
			setResults(previous => ({
				messages: [...(beforeId && previous ? previous.messages : []), ...page.messages],
				hasMore: page.hasMore
			}));
		} catch {
			if (!controller.signal.aborted) setError('搜索失败，请重试');
		} finally {
			if (!controller.signal.aborted) setLoading(false);
		}
	},[query]);
	useEffect(() => {
		if (query.length <= 100) void load();
		return () => active.current?.abort();
	}, [load,query]);
	const rooms = new Map(chats.map(chat => [chat.room, chat]));
	const rows = results?.messages.filter(item => item.id && rooms.has(item.room) &&
		!readConversationPreferences(item.room).hiddenMessageIds?.includes(item.id));
	return <section className={styles.results} aria-label="全局搜索结果">
		<h3>全部聊天记录与文件</h3>
		{rows?.map(item => {
			const chat = rooms.get(item.room)!;
			const content = item.type === 'text' ? item.content : item.file_name || '附件';
			const start = Math.max(0, content.toLowerCase().indexOf(query.toLowerCase()) - 12);
			return <button key={item.id} onClick={() => locate(chat, item.id!)}>
				<strong>{chat.name}</strong><time>{String(item.created_at).slice(0, 16)}</time>
				<span>{item.type !== 'text' && <FileOutlined />} {start > 0 && '…'}{content.slice(start, start + 120)}</span>
			</button>;
		})}
		{!loading && !error && rows?.length === 0 && <p>没有匹配的记录</p>}
		{query.length > 100 && <p>关键词不能超过 100 字</p>}
		{error && <p role="alert">{error}</p>}
		{(loading || error || results?.hasMore) && <Button loading={loading} block icon={<SearchOutlined />}
			onClick={() => void load(results?.messages.at(-1)?.id)}>{error ? '重试' : '加载更多'}</Button>}
	</section>;
}

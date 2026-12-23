import { useConversationWindow } from './useConversationWindow';
import { draftKey, readDraft } from '@/utils/chat-drafts';
import { userStorage } from '@/utils/storage';
import { isGroupChat, isAssistantListItem } from './conversationType';
import { PaneResizer } from '@/shared/ui/PaneResizer';
import { NavigationMenu } from '@/layouts/navigation';
import { FolderEditor, SearchResults } from './WebDiscovery';
import { FolderOutlined, SearchOutlined } from '@ant-design/icons';
import { usePlatform } from '@/platform';
import { useContext, useEffect, useMemo, useState } from 'react';
import { Dropdown, Tooltip } from 'antd';
import {
	readConversationPreferences,
	writeConversationPreferences,
	subscribeConversationPreferences
} from '@/utils/conversation-preferences';
import { TeamOutlined, MoreOutlined } from '@ant-design/icons';
import type { IMessageListItem } from '@/components/ChatTool/type';
import ImageLoad from '@/components/ImageLoad';
import SearchContainer from '@/components/SearchContainer';
import { formatChatListTime } from '@/utils/time';
import styles from './index.module.less';
export default function ConversationList({
	chatList,
	curChatInfo,
	chooseRoom,
	onMarkRead
}: {
	chatList: IMessageListItem[];
	curChatInfo?: IMessageListItem;
	chooseRoom: (item: IMessageListItem, sourceId?: number) => void;
	onMarkRead: (item: IMessageListItem) => void;
}) {
	const menu = useContext(NavigationMenu);
	const { desktop } = usePlatform();
	const [filter, setFilter] = useState('全部');
	const [editing, setEditing] = useState<IMessageListItem>();
	const [searchAll, setSearchAll] = useState(false);
	const minWidth = desktop ? 242 : 290;
	const maxWidth = desktop ? 380 : 440;
	const [width, setWidth] = useState(desktop ? 300 : 364);
	const [query, setQuery] = useState('');
	const [revision, updatePreferences] = useState(0);
	useEffect(() => subscribeConversationPreferences(() => updatePreferences(value => value + 1)), []);
	const keyword = query.trim().toLocaleLowerCase();
	const userId = userStorage.getItem().id;
	const { preferences, folders, unread, sorted } = useMemo(() => {
		// Preferences live outside React. A subscription invalidates this snapshot.
		void revision;
		const preferences = new Map(
			chatList.map(item => [item.room, readConversationPreferences(item.room, userId)])
		);
		const folders = [
			...new Set([...preferences.values()].map(item => item.folder).filter((value): value is string => !!value))
		];
		const pinned: IMessageListItem[] = [],
			rest: IMessageListItem[] = [];
		let unread = 0;
		for (const item of chatList) {
			if (item.unreadCount > 0) unread++;
			(preferences.get(item.room)?.pinned ? pinned : rest).push(item);
		}
		return { preferences, folders, unread, sorted: pinned.concat(rest) };
	}, [chatList, revision, userId]);
	const tabs = ['全部', '未读', '群聊', ...folders.map(name => 'folder:' + name)];
	const activeFilter = tabs.includes(filter) ? filter : '全部';
	const filteredChats = useMemo(
		() =>
			sorted.filter(item => {
				if (activeFilter === '未读' && !item.unreadCount) return false;
				if (activeFilter === '群聊' && (!isGroupChat(item) || isAssistantListItem(item))) return false;
				if (activeFilter.startsWith('folder:') && preferences.get(item.room)?.folder !== activeFilter.slice(7))
					return false;
				return (
					!keyword ||
					[item.name, item.receiver_username, item.type === 'text' ? item.lastMessage : ''].some(value =>
						value?.toLocaleLowerCase().includes(keyword)
					)
				);
			}),
		[sorted, activeFilter, preferences, keyword]
	);
	const rowHeight = desktop ? 72 : 80;
	const range = useConversationWindow(
		searchAll ? 0 : filteredChats.length,
		rowHeight,
		JSON.stringify([activeFilter, keyword, searchAll])
	);
	const menuItems = (item: IMessageListItem) => [
		{ key: 'folder', label: '整理到文件夹', onClick: () => setEditing(item) },
		{
			key: 'read',
			label: '标为已读',
			disabled: isAssistantListItem(item) || !item.unreadCount,
			onClick: () => onMarkRead(item)
		},
		{
			key: 'pin',
			label: preferences.get(item.room)?.pinned ? '取消置顶' : '置顶会话',
			onClick: () => writeConversationPreferences(item.room, { pinned: !preferences.get(item.room)?.pinned })
		},
		{
			key: 'mute',
			label: preferences.get(item.room)?.muted ? '取消免打扰' : '消息免打扰',
			onClick: () => writeConversationPreferences(item.room, { muted: !preferences.get(item.room)?.muted })
		},
		{
			key: 'restore',
			label: '恢复本地隐藏的消息',
			disabled: !preferences.get(item.room)?.hiddenMessageIds?.length,
			onClick: () => writeConversationPreferences(item.room, { hiddenMessageIds: [] })
		}
	];

	return (
		<div className={styles.leftContainer} style={{ '--list-width': width + 'px' } as React.CSSProperties}>
			<PaneResizer
				className={styles.resizer}
				label="会话栏宽度"
				width={width}
				min={minWidth}
				max={maxWidth}
				onResize={setWidth}
			/>
			{desktop && <header className={styles.listTitle}>消息</header>}
			<div className={styles.search}>
				{menu}
				<SearchContainer
					placeholder={desktop ? '搜索会话或联系人' : '搜索会话、账号或最新消息'}
					query={query}
					onSearchChange={value => {
						setQuery(value);
						setSearchAll(false);
					}}
					onSubmit={keyword ? () => setSearchAll(true) : undefined}
				/>
			</div>
			<div className={styles.tabs}>
				{tabs.map(label => (
					<button key={label} aria-pressed={activeFilter === label} onClick={() => setFilter(label)}>
						{label.startsWith('folder:') ? (
							<>
								<FolderOutlined /> {label.slice(7)}
							</>
						) : (
							label
						)}
						{label === '未读' && unread > 0 && <small>{unread}</small>}
					</button>
				))}
			</div>
			{editing && (
				<FolderEditor
					chat={editing}
					folders={folders}
					close={() => {
						setEditing(undefined);
						setFilter('全部');
					}}
				/>
			)}
			<div className={styles.list} ref={range.list}>
				{keyword &&
					(searchAll ? (
						<SearchResults
							key={keyword}
							query={query.trim()}
							chats={chatList}
							locate={(chat, id) => {
								setQuery('');
								setSearchAll(false);
								setFilter('全部');
								chooseRoom(chat, id);
							}}
						/>
					) : (
						<button className={styles.searchAll} onClick={() => setSearchAll(true)}>
							<SearchOutlined /> 搜索全部聊天记录与文件
						</button>
					))}
				{searchAll ? null : filteredChats.length === 0 ? (
					<div className={styles.chat_none}>{keyword ? '没有匹配的会话，试试姓名或账号' : '暂无会话'}</div>
				) : (
					<>
						{range.before > 0 && <div aria-hidden style={{ height: range.before }} />}
						{filteredChats.slice(range.start, range.end).map(item => {
							const items = menuItems(item);
							const draft = curChatInfo?.room !== item.room && readDraft(draftKey(userId, item.room)).text;
							return (
								<Dropdown key={item.room} trigger={['contextMenu']} menu={{ items }}>
									<div className={styles.conversationRow} style={{ height: rowHeight }}>
										<button
											type="button"
											className={`${styles.chat_item} ${isAssistantListItem(item) ? styles.assistant_item : ''} ${curChatInfo?.room === item.room ? styles.selectedChat : ''}`}
											aria-pressed={curChatInfo?.room === item.room}
											title="右键打开会话管理菜单"
											key={item.room}
											id={`chatList_${item.room}`}
											onClick={() => chooseRoom(item)}
										>
											<div className={styles.chat_avatar}>
												<ImageLoad src={item.avatar} />
											</div>
											<div className={styles.chat_info}>
												<div className={styles.chat_name}>
													<span>{item.name}</span>
													{preferences.get(item.room)?.pinned && <small aria-label="已置顶"> · 置顶</small>}
													{preferences.get(item.room)?.muted && <small aria-label="免打扰"> · 免打扰</small>}
													{isGroupChat(item) && <TeamOutlined className={styles.group_icon} />}
												</div>
												<div className={styles.chat_message}>
													{draft ? (
														<>
															<strong className={styles.draftLabel}>[草稿] </strong>
															{draft}
														</>
													) : item.type === 'text' ? (
														item.lastMessage
													) : item.type === 'image' ? (
														'[图片]'
													) : item.type === 'video' ? (
														'[视频]'
													) : item.type === 'file' ? (
														'[文件]'
													) : null}
												</div>
											</div>
											<div className={styles.chat_info_time}>
												<Tooltip
													placement="bottomLeft"
													title={formatChatListTime(item.updated_at)}
													arrow={false}
												>
													<div className={styles.chat_time}>{formatChatListTime(item.updated_at)}</div>
												</Tooltip>
												{item.unreadCount !== 0 && (
													<Tooltip
														placement="bottomLeft"
														title={`未读消息： ${item.unreadCount}`}
														arrow={false}
													>
														<div className={styles.chat_unread}>
															<span>{item.unreadCount}</span>
														</div>
													</Tooltip>
												)}
											</div>
										</button>
										<Dropdown trigger={['click']} menu={{ items }}>
											<button
												type="button"
												className={styles.conversationActions}
												aria-label={`管理会话 ${item.name}`}
												title="会话管理"
											>
												<MoreOutlined />
											</button>
										</Dropdown>
									</div>
								</Dropdown>
							);
						})}
						{range.after > 0 && <div aria-hidden style={{ height: range.after }} />}
					</>
				)}
			</div>
		</div>
	);
}

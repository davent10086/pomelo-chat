import { isGroupChat, isAssistantListItem } from './conversationType';
import { useMessageActions } from './useMessageActions';
import { usePlatform } from '@/platform';
import WebDetails from './WebDetails';
import { ChatHeader } from './ChatHeader';
import { WebPanel } from './WebPanel';
import ConversationList from './ConversationList';
import { setActiveNotificationRoom } from '@/utils/message-notifications';
import { useConversationList } from './useConversationList';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useFileDrop } from './useFileDrop';
import type { ChatToolHandle } from '@/components/ChatTool/type';

import { useAssistantSession, AssistantMemory, AssistantTools } from '@/features/assistant';
import MessageSearch from './MessageSearch';
import { useNormalConversation } from './useNormalConversation';
import styles from './index.module.less';
import { lazy, Suspense } from 'react';
import { IChatListProps, IChatRef } from './type';

import ChatContainer from '@/components/ChatContainer';
import ChatTool from '@/components/ChatTool';
import { ISendMessage, IMessageListItem } from '@/components/ChatTool/type';
import { IGroupChatInfo } from '@/components/CreateGroupChatModal/type';
import { getAiAvatar } from '@/hooks/useAiAssistant';
import useShowMessage from '@/hooks/useShowMessage';
import { IFriendInfo } from '@/pages/address-book/type';
import { userStorage } from '@/utils/storage';

const AssistantWorkspace = lazy(() => import('@/features/assistant/AssistantWorkspace'));
const ConversationReview = lazy(() => import('@/components/ConversationReview'));

const isFriendInfo = (chatInfo: IFriendInfo | IGroupChatInfo): chatInfo is IFriendInfo => {
	return (chatInfo as IFriendInfo).friend_id !== undefined;
};

const Chat = forwardRef<IChatRef, IChatListProps>((props, ref) => {
	const { initSelectedChat } = props;
	const { web, desktop } = usePlatform();

	const [callSlot, setCallSlot] = useState<HTMLDivElement | null>(null);
	const [summarySlot, setSummarySlot] = useState<HTMLDivElement | null>(null);

	const user = userStorage.getItem();
	const showMessage = useShowMessage();
	const onChatError = useCallback(
		(message: string) => showMessage('error', message),
		[showMessage]
	);
	const [curChatInfo, setCurChatInfo] = useState<IMessageListItem>();
	const [focusMessageId, setFocusMessageId] = useState<number>();
	const assistantSelected = isAssistantListItem(curChatInfo);
	const normalRoom = curChatInfo && !assistantSelected ? curChatInfo.room : undefined;
	const normalType = curChatInfo && isGroupChat(curChatInfo) ? 'group' : 'private';
	const chatTool = useRef<ChatToolHandle>(null);
	const receiverId = curChatInfo?.receiver_id, chatName = curChatInfo?.name;
	const fileDrop = useFileDrop(normalRoom, files => { void chatTool.current?.sendFiles(files); }, onChatError);
	useEffect(() => {
		const bridge = window.pomeloDesktop;
		if (!bridge) return;
		void bridge.publishChat(normalRoom && receiverId !== undefined && chatName !== undefined ? {
			room: normalRoom, type: normalType, receiverId, name: chatName
		} : null).catch(() => undefined);
		return () => { void bridge.publishChat(null).catch(() => undefined); };
	}, [normalRoom, normalType, receiverId, chatName]);
	const normal = useNormalConversation(
		normalRoom,
		normalType,
		Number(user.id),
		onChatError,
		focusMessageId
	);
	const { chatList, ensureConversation, updatePreview, refreshChatList, scheduleChatListRefresh } = useConversationList(
		Number(user.id),
		getAiAvatar(),
		onChatError
	);
	const actions = useMessageActions(chatList, normalType, scheduleChatListRefresh);
	const assistant = useAssistantSession(user, showMessage, updatePreview);
	const agentPanelOpen = assistant.panelOpen;
	const historyMsg = assistantSelected ? assistant.messages : normal.historyMsg;
	const newMessage = assistantSelected ? [] : normal.newMessage;

	const [insertTextRequest, setInsertTextRequest] = useState<{ id: number; text: string; room: string }>();
	const insertAgentText = (text?: string) => {
		if (text && curChatInfo)
			setInsertTextRequest(previous => ({
				id: (previous?.id || 0) + 1, text, room: curChatInfo.room
			}));
	};

	const chooseRoom = (item: IMessageListItem, sourceId?: number) => {
		if (curChatInfo?.room === item.room) {
			if (sourceId && !isAssistantListItem(item)) { normal.closePanel(); void normal.locate(sourceId); }
			return;
		}

		normal.leave();
		assistant.leave();
		setInsertTextRequest(undefined);
		setFocusMessageId(sourceId);
		setCurChatInfo(item);
		if (isAssistantListItem(item)) assistant.enter();
		void refreshChatList();
	};

	const review = normalRoom && curChatInfo && <Suspense fallback={null}><ConversationReview inline={web ? { active: normal.panel === 'review', close: normal.closePanel } : undefined} key={`${user.id}:${normalRoom}`}
		room={normalRoom} name={curChatInfo.name} conversations={chatList.filter(item => !isAssistantListItem(item))}
		messages={normal.displayMessages}
		onLocate={(id, room) => {
			const target = chatList.find(item => item.room === room);
			if (target) chooseRoom(target, id);
			else if (room === normalRoom) void normal.locate(id);
			else showMessage('warning', '来源会话已不可用');
		}}
		onInsertText={text => insertAgentText(text)} /></Suspense>;

	const agentPanel = <AssistantTools assistant={assistant} normalRoom={web ? normalRoom : undefined}
		review={web && normalRoom ? review : undefined} chatList={chatList.filter(item => !isAssistantListItem(item))}
		chooseRoom={chooseRoom} insertAgentText={insertAgentText} />;

	const openConversation = useRef(chooseRoom);
	openConversation.current = chooseRoom;
	useEffect(() => {
		setActiveNotificationRoom(curChatInfo?.room);
		return () => setActiveNotificationRoom(undefined);
	}, [curChatInfo?.room]);
	useEffect(() => {
		const listener = (event: Event) => {
			const room = (event as CustomEvent<string>).detail;
			const item = chatList.find(chat => chat.room === room);
			if (item) openConversation.current(item);
		};
		window.addEventListener('pomelo-open-conversation', listener);
		const pending = sessionStorage.getItem('pomelo-open-room');
		if (pending && chatList.some(chat => chat.room === pending)) {
			sessionStorage.removeItem('pomelo-open-room');
			listener(new CustomEvent('pomelo-open-conversation', { detail: pending }));
		}
		return () => window.removeEventListener('pomelo-open-conversation', listener);
	}, [chatList]);

	const sendMessage = async (message: ISendMessage, onAccepted?: () => void) => {
		if (assistantSelected && curChatInfo)
			await assistant.sendAssistantMessage(message, curChatInfo, onAccepted);
		else {
			await normal.send(message);
			onAccepted?.();
			scheduleChatListRefresh();
		}
	};
	// Initial selection is a mount-time snapshot; later navigation uses chooseRoom.
	const [initialConversation] = useState(() => ({ selected: initSelectedChat, refresh: refreshChatList, ensure: ensureConversation, enter: assistant.enter, welcome: assistant.welcome }));
	useEffect(() => {
		let disposed = false;
		const initSelectedChat = initialConversation.selected;
		void initialConversation.refresh().then(items => {
			if (disposed || !initSelectedChat) return;
			let item = items?.find(chat => chat.room === initSelectedChat.room);
			if (!item) {
				item = {
					receiver_id: isFriendInfo(initSelectedChat)
						? initSelectedChat.friend_user_id
						: initSelectedChat.id,
					name: isFriendInfo(initSelectedChat) ? initSelectedChat.remark : initSelectedChat.name,
					receiver_username: isFriendInfo(initSelectedChat) ? initSelectedChat.username : undefined,
					room: initSelectedChat.room,
					avatar: initSelectedChat.avatar,
					updated_at: new Date(),
					unreadCount: 0,
					lastMessage: 'No message history',
					type: 'text'
				};
				initialConversation.ensure(item);
			}
			setCurChatInfo(item);
			if (isAssistantListItem(item)) {
				initialConversation.enter();
				initialConversation.welcome(item.room);
			}
		});
		return () => {
			disposed = true;
		};
	}, [initialConversation]);

	useImperativeHandle(ref, () => ({
		scheduleChatListRefresh,
		refreshChatList: async () => {
			await refreshChatList();
		}
	}));

	return (
		<>
			{actions.forwardDialog}
			<div className={`${styles.chatList} ${curChatInfo ? styles.activeConversation : ''}`}>
				<ConversationList chatList={chatList} curChatInfo={curChatInfo} chooseRoom={chooseRoom} onMarkRead={actions.markRead} />
				<div className={styles.rightContainer}>
					{web && !curChatInfo ? (
						<div className={styles.welcome}>
							<p>选择一个会话开始聊天</p>
						</div>
					) : !curChatInfo ? (
						<div className={styles.desktopWelcome}>
							<img src="/yuzu-chat.svg" alt="" />
							<h1>Pomelo Chat</h1>
							<p>选择左侧会话，或从柚子助手开始</p>
							<button type="button" disabled={!chatList.some(isAssistantListItem)} onClick={() => {
								const item = chatList.find(isAssistantListItem);
								if (item) chooseRoom(item);
							}}>与柚子助手聊天</button>
						</div>
					) : (
						<div className={styles.chat_window}>
							<ChatHeader curChatInfo={curChatInfo} normal={normal} assistantSelected={assistantSelected}
								agentPanelOpen={agentPanelOpen} onToggleAssistant={assistant.togglePanel}
								review={review} setCallSlot={setCallSlot} setSummarySlot={setSummarySlot}
								onBack={() => {
									assistant.closePanel();
									setCurChatInfo(undefined);
									normal.leave();
									assistant.leave();
								}} />
							<div
								className={`${styles.chat_body} ${(web ? normal.panel : normal.searchOpen) ? styles.searchPanelOpen : ''} ${
									agentPanelOpen && isAssistantListItem(curChatInfo) ? styles.agentPanelOpen : ''
								}`}
							>
								<div key={web ? 'chat:' + curChatInfo.room : undefined} className={styles.chat_main} {...fileDrop.handlers} role="region" aria-label="聊天区域">
									{fileDrop.active && <div className={styles.fileDropOverlay} role="status">松开即可上传并发送文件<span>最多 10 个文件，单个不超过 100MB</span></div>}
									<div className={styles.chat_content}>
										{assistantSelected && !assistant.messages.length && (
											<div className={styles.aiWelcome}>
												<img src="/ai-assistant.svg" alt="" />
												<h2>今天想聊点什么？</h2>
												{['帮我整理今天的待办', '帮我起草一条回复'].map(prompt =>
													<button key={prompt} onClick={() => insertAgentText(prompt)}>{prompt}</button>)}
											</div>
										)}
										{normal.locating && (
											<div>
												<button
													type="button"
													onClick={() => {
														normal.returnToLatest();
														setFocusMessageId(undefined);
													}}
												>
													返回最新消息
												</button>
												{normal.hasAfter && (
													<button
														type="button"
														disabled={normal.loading}
														onClick={() => void normal.loadNewer()}
													>
														加载较新消息
													</button>
												)}
											</div>
										)}
										<ChatContainer
											onRecall={assistantSelected ? undefined : actions.recall}
											onQuote={assistantSelected ? undefined : message => insertAgentText(`「${message.sender_name || (message.sender_id === user.id ? '我' : curChatInfo.receiver_username ? curChatInfo.name : `用户 ${message.sender_id}`)}：${message.content.slice(0, 1000)}」\n`)}
											onForward={assistantSelected ? undefined : actions.forward}
											summarySlot={assistantSelected ? summarySlot : null}
											key={`${curChatInfo.room}:${normal.locating ? 'history' : 'live'}`}
											onRetry={normal.retry}
											onCancelRetry={normal.cancel}
											onAtBottomChange={normal.onAtBottom}
											historyMsg={historyMsg}
											messages={assistantSelected ? assistant.messages : normal.displayMessages}
											newMsg={newMessage}
											hasMoreHistory={!assistantSelected && normal.hasMoreHistory}
											historyLoading={normal.loading}
											onLoadMoreHistory={normal.loadOlder}
											focusMessageId={normal.focusId}
										/>
									</div>
									<div className={styles.chat_input}>
										<ChatTool
											ref={chatTool}
											callSlot={web && normalRoom ? callSlot : null}
											key={`${user.id}:${curChatInfo.room}`}
											curChatInfo={curChatInfo}
											sendMessage={sendMessage}
											recentMessages={assistantSelected ? assistant.messages : normal.messages}
											userProfile={user}
											externalInsertText={insertTextRequest?.room === curChatInfo.room ? insertTextRequest : undefined}
										/>
									</div>
								</div>
								{web && normalRoom && <WebPanel key={'panel:' + normalRoom} active={normal.panel} select={normal.setPanel}
									workspace={<Suspense fallback={<div role="status">正在加载助手…</div>}>
										<AssistantWorkspace user={user} expanded={normal.panel === 'assistant'}
											chat={{ room: normalRoom, name: curChatInfo.name, type: normalType, receiverId: curChatInfo.receiver_id }}
											onInsert={value => { insertAgentText(value); normal.closePanel(); }} />
									</Suspense>}
									review={agentPanel} chat={curChatInfo} messages={normal.displayMessages}
									onLocate={id => void normal.locate(id)} />}
								{desktop && normalRoom && normal.panel === 'details' && <WebDetails key={normalRoom} chat={curChatInfo}
									messages={normal.displayMessages} close={normal.closePanel} />}
								{!web && normal.searchOpen && normalRoom && (
									<MessageSearch
										key={normalRoom}
										room={normalRoom}
										type={normalType}
										messages={[...historyMsg, ...newMessage]}
										onLocate={id => {
											void normal.locate(id);
										}}
										onClose={normal.closePanel}
									/>
								)}
								{agentPanelOpen && isAssistantListItem(curChatInfo) && (
									<aside className={styles.agentPanel} aria-label="柚子助手工具面板">
										<button
											type="button"
											className={styles.agentPanelClose}
											onClick={() => assistant.closePanel()}
										>
											返回聊天
										</button>
										{agentPanel}
									</aside>
								)}
							</div>
						</div>
					)}
				</div>
			</div>
			<AssistantMemory assistant={assistant} />
		</>
	);
});

Chat.displayName = 'Chat';
export default Chat;

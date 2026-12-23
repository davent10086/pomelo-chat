import { lazy, Suspense } from 'react';
import { sectionFor } from '@/layouts/navigation';
import { WebLayout } from '@/layouts/WebLayout';
import { DesktopLayout } from '@/layouts/DesktopLayout';
import { usePlatform } from '@/platform';
import { Button, Modal } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

import styles from '@/layouts/layout.module.less';
import { IChatRef, IAddressBookRef } from './type';

import { CallModal } from '@/features/calls/CallModal';
import { ICallReceiverInfo } from '@/components/AudioModal/type';
import { IGroupChatInfo } from '@/components/CreateGroupChatModal/type';
import ImageLoad from '@/components/ImageLoad';
import { createChannel } from '@/services/channels';
import useShowMessage from '@/hooks/useShowMessage';
import { IFriendInfo } from '@/pages/address-book/type';
import Chat from '@/pages/chat';
import { HttpStatus } from '@/utils/constant';
import { handleLogout } from '@/utils/logout';
import { clearSessionStorage, tokenStorage, userStorage } from '@/utils/storage';
import { safeParse } from '@/utils/safe-parse';
import type ReconnectingWebSocket from '@/utils/websocket';
import Request from '@/utils/request';
import { notificationsEnabled, toggleMessageNotifications, showMessageNotification, type MessageNotice } from '@/utils/message-notifications';


const ChangePerInfoModal = lazy(() => import('@/components/ChangePerInfoModal'));
const ChangePwdModal = lazy(() => import('@/components/ChangePwdModal'));
const AddressBook = lazy(() => import('@/pages/address-book'));
const ChatFiles = lazy(() => import('@/pages/files'));

const Container = () => {
	const showMessage = useShowMessage();
	const navigate = useNavigate();
	const location = useLocation();
	const { web } = usePlatform();
	const chatPath = web && location.pathname.startsWith('/web') ? '/web' : '/chat';
	// H11: userStorage.getItem() 已返回对象，无需 JSON.parse
	const user = userStorage.getItem();
	const username = user.username;
	const [notificationsOn, setNotificationsOn] = useState(notificationsEnabled);
	const section = sectionFor(location.pathname);
	const [showProfile, setProfile] = useState(false);
	const [openForgetModal, setForgetModal] = useState(false);
	const [openInfoModal, setInfoModal] = useState(false);
	const [openAudioModal, setAudioModal] = useState(false);
	const [openVideoModal, setVideoModal] = useState(false);
	const socket = useRef<ReconnectingWebSocket | null>(null);
	const addressBookRef = useRef<IAddressBookRef>(null);
	const chatRef = useRef<IChatRef>(null);
	const [initSelectedChat, setInitSelectedChat] = useState<IFriendInfo | IGroupChatInfo | null>(
		null
	);
	const [callId, setCallId] = useState<string>();
	const [room, setRoom] = useState<string>('');
	const [curMode, setCurMode] = useState<string>('');
	const [callReceiverList, setCallReceiverList] = useState<ICallReceiverInfo[]>([]);
	useEffect(() => {
		const open = (event: Event) => {
			const room = (event as CustomEvent<string>).detail;
			if (typeof room !== 'string' || !room) return;
			sessionStorage.setItem('pomelo-open-room', room);
			navigate(chatPath);
		};
		window.addEventListener('pomelo-open-conversation', open);
		return () => window.removeEventListener('pomelo-open-conversation', open);
	}, [navigate, chatPath]);

	const handleForgetModal = (visible: boolean) => setForgetModal(visible);
	const handleInfoModal = (visible: boolean) => setInfoModal(visible);
	const handleAudioModal = (visible: boolean) => setAudioModal(visible);
	const handleVideoModal = (visible: boolean) => setVideoModal(visible);

	const confirmLogout = async () => {
		try {
			const res = await handleLogout(user);
			if (res.code === HttpStatus.SUCCESS) {
				clearSessionStorage();
				showMessage('success', '退出成功');
				if (socket.current !== null) {
					socket.current.destroy();
					socket.current = null;
				}
				navigate('/login');
			} else {
				showMessage('error', '退出失败, 请重试');
			}
		} catch {
			showMessage('error', '退出失败, 请重试');
		}
	};

	const infoContent = (
		<div className={styles.infoContent}>
			<div className={styles.infoContainer}>
				<div className={styles.avatar}>
					<ImageLoad src={user.avatar} />
				</div>
				<div className={styles.info}>
					<div className={styles.name}>{user.name}</div>
					<div> 手机号：{user.phone}</div>
					<div>
						{user.signature === '' ? '暂无个性签名' : user.signature}
					</div>
				</div>
			</div>
			<div className={styles.btnContainer}>
				<Button size="small" onClick={() => {
					void toggleMessageNotifications().then(setNotificationsOn).catch(error => showMessage('warning', error.message));
				}}>{notificationsOn ? '关闭消息提醒' : '开启消息提醒'}</Button>
				<Button
					size="small"
					onClick={() => {
						setProfile(false);
						handleForgetModal(true);
					}}
				>
					修改密码
				</Button>
				<Button
					size="small"
					onClick={() => {
						setProfile(false);
						handleInfoModal(true);
					}}
				>
					修改信息
				</Button>
			</div>
		</div>
	);

	// 进入主页面时建立 websocket 连接（H3: 携带 token 认证）
	const initSocket = useCallback(() => {
		socket.current?.destroy();
		const { ws, token } = createChannel({ kind: 'notifications', username });

		let refreshVersion = 0;
		const refresh = () => {
			const version = ++refreshVersion;
			console.log('[通知管道] 连接成功');
			addressBookRef.current?.refreshFriendList();
			addressBookRef.current?.refreshGroupChatList();
			chatRef.current?.refreshChatList();
			void Request.get<{ call: { callId: string; room: string; mode: string; callReceiverList: ICallReceiverInfo[] } | null }>('/rtc/current').then(result => {
				const call = result.data.data?.call;
				if (result.data.code !== 200 || socket.current !== ws || tokenStorage.getItem() !== token || version !== refreshVersion) return;
				if (!call) {
					setCallId(undefined);
					setAudioModal(false);
					setVideoModal(false);
					return;
				}
				setCallId(call.callId); setRoom(call.room); setCurMode(call.mode); setCallReceiverList(call.callReceiverList);
				if (call.mode.includes('audio')) setAudioModal(true); else setVideoModal(true);
			}).catch(() => undefined);
		};

		ws.onMessage = e => {
			// H11: safeParse 保护，非法 JSON 不致白屏
			const message = safeParse<{ name: string; callId?: string; status?: string; memberStatus?: string; mediaGeneration?: number; callReceiverList?: ICallReceiverInfo[]; room?: string; mode?: string }>(e.data, { name: '' });
			switch (message.name) {
				case 'notification_ready':
				case 'notification_resync':
					refresh();
					break;
				case 'friendList':
					addressBookRef.current?.refreshFriendList();
					break;
				case 'groupChatList':
					addressBookRef.current?.refreshGroupChatList();
					break;
				case 'chatList':
					if ('notice' in message && message.notice) showMessageNotification(message.notice as MessageNotice);
					chatRef.current?.scheduleChatListRefresh();
					break;
				case 'call_state':
					refreshVersion++;
					window.dispatchEvent(new CustomEvent('pomelo-call-state', {detail: message}));
					break;
				case 'create_room': {
					refreshVersion++;
					try {
						const { callReceiverList, room, mode } = message;
						if (callReceiverList && room && mode) {
							setCallId(message.callId);
							setCallReceiverList(callReceiverList);
							setRoom(room);
							setCurMode(mode);
							if (mode.includes('audio')) {
								setAudioModal(true);
							} else {
								setVideoModal(true);
							}
						}
					} catch {
						showMessage('error', '音视频通话响应失败');
					}
					break;
				}
			}
		};

		ws.onClose = event => {
			if (event.code === 4001) setTimeout(() => {
				if (tokenStorage.getItem() !== token) return;
				clearSessionStorage(); navigate('/login');
			},300);
		};
		ws.onError = () => {
			console.error('[通知管道] 连接出错，将自动重连');
		};

		ws.onReconnecting = retryCount => {
			console.log(`[通知管道] 正在重连... 第 ${retryCount} 次`);
		};

		ws.onMaxRetriesReached = () => {
			showMessage('error', '通知服务连接失败，请刷新页面重试');
		};

		ws.connect();
		socket.current = ws;
	}, [username, navigate, showMessage]);
	// L1: 添加 cleanup，组件卸载时关闭 socket
	useEffect(() => {
		initSocket();
		window.addEventListener('pomelo-token-changed', initSocket);
		return () => {
			window.removeEventListener('pomelo-token-changed', initSocket);
			if (socket.current) {
				socket.current.destroy();
				socket.current = null;
			}
		};
	}, [initSocket]);

	const handleChooseChat = (item: IFriendInfo | IGroupChatInfo) => {
		navigate(chatPath);
		setInitSelectedChat(item);
	};

	const page = section === 'chat' ? <Chat initSelectedChat={initSelectedChat} ref={chatRef} />
		: section === 'files' ? <ChatFiles />
		: <AddressBook handleChooseChat={handleChooseChat} ref={addressBookRef} />;

	return (
		<div className={styles.parentContainer}>
			<div className={styles.container}>
				{web ? <WebLayout section={section} logout={confirmLogout} openProfile={() => setProfile(true)}>
					<Suspense fallback={<div role="status">正在加载…</div>}>{page}</Suspense>
				</WebLayout> : <DesktopLayout section={section} avatar={user.avatar} infoContent={infoContent} confirmLogout={confirmLogout}>
					<Suspense fallback={<div role="status">正在加载…</div>}>{page}</Suspense>
				</DesktopLayout>}
			</div>
			{web && <Modal open={showProfile} onCancel={() => setProfile(false)} title="个人设置" footer={null}>{infoContent}</Modal>}
			<Suspense fallback={null}>
			{openForgetModal && (
				<ChangePwdModal openmodal={openForgetModal} handleModal={handleForgetModal} />
			)}
			{openInfoModal && (
				<ChangePerInfoModal openmodal={openInfoModal} handleModal={handleInfoModal} />
			)}
			</Suspense>
			{openAudioModal && callReceiverList.length && (
				<CallModal
					openmodal={openAudioModal}
					handleModal={handleAudioModal}
					status="receive"
					type={curMode.includes('private') ? 'private' : 'group'}
					callInfo={{ room, callId, callReceiverList }}
				/>
			)}
			{openVideoModal && callReceiverList.length && (
				<CallModal video
					openmodal={openVideoModal}
					handleModal={handleVideoModal}
					status="receive"
					type={curMode.includes('private') ? 'private' : 'group'}
					callInfo={{ room, callId, callReceiverList }}
				/>
			)}
		</div>
	);
};

export default Container;

import { createHistorySync, type HistoryPage } from './history-sync';
import { useCallback, useEffect, useRef, useState } from 'react';

import type { IConnectParams } from './type';
import type { IMessageItem } from '@/components/MessageShow/type';

import { wsBaseURL } from '@/config';
import { safeParse } from '@/utils/safe-parse';
import { tokenStorage } from '@/utils/storage';
import ReconnectingWebSocket from '@/utils/websocket';
import request from '@/utils/request';
import { mergeMessages } from '@/utils/message-merge';
import { SendQueue } from './send-queue';
import type { ISendMessage } from '@/components/ChatTool/type';

interface UseChatSocketOptions {
	onError: (message: string) => void;
}

/** Owns socket lifecycle and received-message state for a non-AI chat session. */
export const useChatSocket = ({ onError }: UseChatSocketOptions) => {
	const currentParams = useRef<IConnectParams>();
	const generation = useRef(0);
	const lastSequence = useRef(0);
	const eventCursor = useRef<number>();
	// A recall mutates a row without advancing room_seq. Full resync must
	// include the oldest cached row, including pages loaded by scrolling.
	const oldestSequence = useRef(Infinity);
	const rememberPage = useCallback((page: IMessageItem[]) => {
		for (const item of page) {
			const seq = Number(item.room_seq);
			if (Number.isSafeInteger(seq) && seq > 0)
				oldestSequence.current = Math.min(oldestSequence.current, seq);
		}
	}, []);
	const queue = useRef<SendQueue>();
	const syncController = useRef<AbortController>();
	const [synchronized, setSynchronized] = useState(false);
	const historyRequest = useRef<AbortController>();
	const historyBusy = useRef(false);
	const [historyLoading, setHistoryLoading] = useState(false);
	const socket = useRef<ReconnectingWebSocket | null>(null);
	const [historyMsg, setHistoryMsg] = useState<IMessageItem[]>([]);
	const [newMessage, setNewMessage] = useState<IMessageItem[]>([]);
	const [peerRead, setPeerRead] = useState({ room: '', sequence: 0 });
	const [historyCursor, setHistoryCursor] = useState<number | undefined>();
	const [hasMoreHistory, setHasMoreHistory] = useState(false);

	const closeSocket = useCallback(() => {
		generation.current++;
		syncController.current?.abort();
		queue.current?.stop();
		queue.current = undefined;
		setSynchronized(false);
		historyRequest.current?.abort();
		historyBusy.current = false;
		setHistoryLoading(false);
		socket.current?.destroy();
		socket.current = null;
	}, []);

	const resetMessages = useCallback(() => {
		lastSequence.current = 0;
		eventCursor.current = undefined;
		oldestSequence.current = Infinity;
		setPeerRead({ room: '', sequence: 0 });
		setHistoryMsg([]);
		setNewMessage([]);
		setHistoryCursor(undefined);
		setHasMoreHistory(false);
	}, []);

	const connect = useCallback(
		(connectParams: IConnectParams) => {
			closeSocket();
			currentParams.current = connectParams;
			const epoch = generation.current;
			const receiveReadCursor = (sequence: number | undefined) => {
				if (
					epoch !== generation.current ||
					connectParams.type !== 'private' ||
					!Number.isSafeInteger(sequence) ||
					Number(sequence) < 0
				)
					return;
				setPeerRead(previous => ({
					room: connectParams.room,
					sequence: Math.max(
						previous.room === connectParams.room ? previous.sequence : 0,
						Number(sequence)
					)
				}));
			};
			const controller = new AbortController();
			syncController.current = controller;
			const token = tokenStorage.getItem();
			const ws = new ReconnectingWebSocket(
				`${wsBaseURL}/message/connect_chat?room=${encodeURIComponent(connectParams.room)}&id=${connectParams.sender_id}&type=${connectParams.type}`,
				undefined,
				token ? ['pomelo-token', token] : undefined
			);
			queue.current = new SendQueue({
				userId: Number(connectParams.sender_id),
				room: connectParams.room,
				chatType: connectParams.type,
				send: message => {
					if (epoch !== generation.current || ws.readyState !== WebSocket.OPEN) return false;
					ws.send(JSON.stringify(message));
					return true;
				},
				onMessages: incoming => {
					if (epoch === generation.current)
						setNewMessage(previous => mergeMessages(previous, incoming));
				},
				onState: (id, status, failureReason) => {
					if (epoch === generation.current)
						setNewMessage(previous =>
							previous.map(item =>
								(item.clientMsgId || item.client_msg_id) === id && item.status !== 'sent'
									? { ...item, status, failureReason }
									: item
							)
						);
				},
				onError
			});
			const applyPage = (page: HistoryPage) => {
				receiveReadCursor(page.peerReadSeq);
				if (page.eventCursor !== undefined)
					eventCursor.current = Math.max(eventCursor.current ?? 0, page.eventCursor);
				const batch = page.messages.map(item => ({ ...item, status: 'sent' as const }));
				if (!batch.length) return;
				rememberPage(batch);
				setHistoryMsg(previous => mergeMessages(previous, batch));
				void queue.current?.acknowledge(batch);
				setNewMessage(previous => previous.filter(item => !batch.some(m =>
					(m.id && m.id === item.id) ||
					(m.client_msg_id && m.client_msg_id === item.clientMsgId && String(m.sender_id) === String(item.sender_id))
				)));
				lastSequence.current = Math.max(lastSequence.current, ...batch.map(m => Number(m.room_seq || 0)));
			};
			const sync = createHistorySync({
				signal: controller.signal,
				ready: setSynchronized,
				onRetry: () => onError('补齐消息失败，正在重试'),
				apply: applyPage,
				pull: async (key, after) => {
					const res = await request.get<HistoryPage>('/message/history', {
						signal: controller.signal,
						params: { room: connectParams.room, type: connectParams.type, [key]: after, limit: 80 }
					});
					if (res.data.code !== 200) throw new Error('History unavailable');
					return res.data.data;
				}
			});
			const observeEvent = (item: IMessageItem) => {
				if (eventCursor.current !== undefined && item.event_seq === eventCursor.current + 1)
					eventCursor.current++;
			};
			ws.onMessage = async event => {
				if (epoch !== generation.current) return;
				const message = safeParse<
					| IMessageItem
					| IMessageItem[]
					| {
							name?: string;
							messages?: IMessageItem[];
							hasMore?: boolean;
							nextBeforeId?: number;
							eventCursor?: number;
							fromSeq?: number;
							client_msg_id?: string;
							id?: number;
							room_seq?: number;
							room?: string;
							userId?: number | string;
							roomSeq?: number;
							peerReadSeq?: number;
							message?: string | IMessageItem;
							code?: string;
							retryAfterMs?: number;
							retryable?: boolean;
					  }
				>(event.data, []);
				if (Array.isArray(message)) {
					rememberPage(message);
					setHistoryMsg(message.map(item => ({ ...item, status: 'sent' })));
					return;
				}
				if (message && typeof message === 'object' && 'name' in message) {
					if (message.name === 'message_updated' && typeof message.message === 'object' && message.message?.room === connectParams.room) {
						observeEvent(message.message);
						const updated = { ...message.message, status: 'sent' as const };
						setHistoryMsg(previous => mergeMessages(previous, [updated]));
						setNewMessage(previous => mergeMessages(previous, [updated]));
						return;
					}
					if (message.name === 'read_receipt') {
						if (
							message.room === connectParams.room &&
							message.userId !== undefined &&
							String(message.userId) !== String(connectParams.sender_id)
						)
							receiveReadCursor(message.roomSeq);
						return;
					}
					if (message.name === 'history') {
						const since = lastSequence.current;
						const previousEvent = eventCursor.current;
						// Never replace a pre-disconnect cursor with a newer snapshot.
						if (previousEvent === undefined && Number.isSafeInteger(message.eventCursor))
							eventCursor.current = message.eventCursor;
						applyPage({ messages: message.messages || [], hasMore: false, peerReadSeq: message.peerReadSeq });
						if (previousEvent !== undefined && message.eventCursor !== undefined)
							void sync.request('afterEvent', previousEvent);
						else if (since > 0)
							void sync.request('afterSeq', Math.min(since, oldestSequence.current - 1));
						await sync.resume();
						if (epoch !== generation.current) return;
						void queue.current?.recover();
						if (epoch !== generation.current) return;
						setHistoryCursor(message.nextBeforeId);
						setHasMoreHistory(Boolean(message.hasMore));
						return;
					}
					if (message.name === 'resync') {
						if (Number.isSafeInteger(message.fromSeq) && Number(message.fromSeq) >= 0)
							await sync.request('afterSeq', Math.min(Number(message.fromSeq), lastSequence.current));
						else if (eventCursor.current !== undefined)
							await sync.request('afterEvent', eventCursor.current);
						else await sync.request('afterSeq', Math.min(oldestSequence.current - 1, lastSequence.current));
						return;
					}
					if (message.name === 'ack' && message.client_msg_id) {
						if (message.room_seq) oldestSequence.current = Math.min(oldestSequence.current, message.room_seq);
						void queue.current?.acknowledge([
							{ client_msg_id: message.client_msg_id, sender_id: Number(connectParams.sender_id) }
						]);
						setNewMessage(previous =>
							previous.map(item =>
								item.clientMsgId === message.client_msg_id
									? {
											...item,
											id: message.id,
											client_msg_id: message.client_msg_id,
											room_seq: message.room_seq,
											status: 'sent',
											failureReason: undefined
										}
									: item
							)
						);
						return;
					}
					if (message.name === 'error') {
						if (message.client_msg_id)
							void queue.current?.reject(
								message.client_msg_id,
								typeof message.message === 'string' ? message.message : '消息发送失败，请核对后重试',
								message.code === 'MESSAGE_OVERLOADED' && message.retryable
									? message.retryAfterMs
									: undefined
							);
						onError('消息发送失败，请稍后重试');
						return;
					}
				}
				const incoming = message as IMessageItem;
				if (!incoming.content || incoming.room !== connectParams.room) return;
				// Receipt means parsed by this client, not rendered or read by its user.
				const receipt = (message as IMessageItem & { receipt?: string }).receipt;
				if (typeof receipt === 'string' && /^[a-f0-9]{32}$/.test(receipt))
					ws.send(JSON.stringify({ name: 'delivery_ack', receipt }));
				observeEvent(incoming);
				rememberPage([incoming]);
				const previousSequence = lastSequence.current;
				if (Number(incoming.room_seq) > previousSequence + 1)
					void sync.request('afterSeq', previousSequence);
				lastSequence.current = Math.max(lastSequence.current, Number(incoming.room_seq || 0));
				void queue.current?.acknowledge([incoming]);
				setNewMessage(previous => mergeMessages(previous, [{ ...incoming, status: 'sent' }]));
			};
			ws.onClose = () => {
				sync.disconnect();
				if (epoch === generation.current) {
					setSynchronized(false);
					// Mutable message state is reloaded after an offline interval.
					oldestSequence.current = Infinity;
					setHistoryMsg([]);
					setNewMessage(previous => previous.filter(item => item.status !== 'sent'));
					queue.current?.disconnected();
				}
			};
			ws.onError = () => {
				if (epoch === generation.current) onError('消息连接失败，正在重连…');
			};
			ws.onMaxRetriesReached = () => {
				if (epoch === generation.current) onError('消息连接失败，请刷新页面重试');
			};
			ws.connect();
			socket.current = ws;
		},
		[closeSocket, onError, rememberPage]
	);

	useEffect(() => {
		const handler = () => {
			if (currentParams.current && socket.current) connect(currentParams.current);
		};
		window.addEventListener('pomelo-token-changed', handler);
		window.addEventListener('pomelo-logout', closeSocket);
		return () => {
			window.removeEventListener('pomelo-token-changed', handler);
			window.removeEventListener('pomelo-logout', closeSocket);
		};
	}, [connect, closeSocket]);
	const send = useCallback(async (message: ISendMessage) => {
		if (!queue.current) throw new Error('消息连接尚未初始化');
		return queue.current.enqueue(message);
	}, []);
	const retry = useCallback((item: IMessageItem) => {
		const id = item.clientMsgId || item.client_msg_id;
		if (id) void queue.current?.recover(id);
	}, []);
	const cancel = useCallback((item: IMessageItem) => {
		const id = item.clientMsgId || item.client_msg_id;
		if (id) void queue.current?.cancel(id);
	}, []);
	useEffect(() => () => closeSocket(), [closeSocket]);

	const openConversation = useCallback(
		(params: IConnectParams) => {
			closeSocket();
			resetMessages();
			connect(params);
		},
		[closeSocket, resetMessages, connect]
	);
	const leaveConversation = useCallback(() => {
		currentParams.current = undefined;
		closeSocket();
		resetMessages();
	}, [closeSocket, resetMessages]);
	const loadOlder = useCallback(async () => {
		const params = currentParams.current;
		if (!params || !historyCursor || !hasMoreHistory || historyBusy.current) return;
		const epoch = generation.current;
		historyBusy.current = true;
		setHistoryLoading(true);
		const controller = new AbortController();
		historyRequest.current = controller;
		try {
			const response = await request.get<{
				messages: IMessageItem[];
				hasMore: boolean;
				nextBeforeId?: number;
			}>('/message/history', {
				params: { room: params.room, type: params.type, beforeId: historyCursor, limit: 30 },
				signal: controller.signal
			});
			if (epoch !== generation.current) return;
			if (response.data.code !== 200) throw new Error('History unavailable');
			rememberPage(response.data.data.messages);
			setHistoryMsg(previous => mergeMessages(previous, response.data.data.messages));
			setHistoryCursor(response.data.data.nextBeforeId);
			setHasMoreHistory(response.data.data.hasMore);
		} catch {
			if (epoch === generation.current) onError('无法加载历史消息，请重试');
		} finally {
			if (epoch === generation.current) {
				historyBusy.current = false;
				setHistoryLoading(false);
			}
		}
	}, [historyCursor, hasMoreHistory, onError, rememberPage]);
	return {
		peerRead,
		retry,
		cancel,
		synchronized,
		historyMsg,
		newMessage,
		hasMoreHistory,
		historyLoading,
		loadOlder,
		openConversation,
		leaveConversation,
		send
	};
};

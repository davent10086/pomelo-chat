import { runsDelivery, servesChat } from '../../shared/process-role';
import { countMessageMetric } from '../../infrastructure/message-metrics';
import * as readModel from '../../read-models/realtime';
import type { WebSocket } from 'ws';
import { better_chat } from '../../infrastructure/redis';
import { validateSessionSocket, validateSessionSockets } from './session-sockets';
import { authorizeChatRoom, authorizedGroupMembers } from '../social/public';
import { NotificationUser, notifyChatListUsers } from './notification';
import { sendSocketFrame } from './socket-send';
import { fanoutPublisher, publishFanout } from './fanout-publisher';
import {
	trackDelivery,
	startDeliveryObservation,
	stopDeliveryObservation
} from './delivery-observation';
import { forEachConcurrent } from '../../shared/parallel';
import { startMessageOutbox, stopMessageOutbox, enableMessageOutbox, startOutboxWakeups } from '../messaging/public';
import { formatHistoryMessages, startRecallDelivery, stopRecallDelivery } from '../messaging/public';
import type {
	FanoutPayload,
	OutboundMessage,
	HistoryMessageRow,
	ChatType,
	UserId,
	OutboxDeliveryContext
} from '../messaging/contracts';
import type { ResyncFrame, ReadReceiptFrame, MessageUpdatedFrame } from '../messaging/contracts';
export const ChatRooms: Record<
	string,
	Record<string, { ws: WebSocket; userId: UserId; type: ChatType }>
> = {};
const lastDeliveredSequence = new WeakMap<WebSocket, number>();
const channelPrefix = `${process.env.REDIS_KEY_PREFIX || ''}pomelo:message:fanout:`;
export const roomChannel = (room: string) => channelPrefix + room;
const INSTANCE_ID = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
let subscriber: ReturnType<typeof better_chat.duplicate> | undefined;
let subscribed = false;
export const roomFanoutReady = () => subscribed && subscriber?.status === 'ready' && fanoutPublisher.status === 'ready';
const onRedisEnd = () => subscriber?.disconnect();
export const sendFrame = (ws: WebSocket, frame: unknown): void => {
	if (ws.readyState !== 1) return;
	try {
		sendSocketFrame(ws, frame);
	} catch (err) {
		console.error('[message] frame send failed:', err);
	}
};

// Redis callbacks can overlap while checking membership. Serialize data
// frames per room so an older check cannot finish behind a newer sequence.
const roomTails = new Map<string, { tail: Promise<void>; pending: number }>();
export const sendLocalRoom = async (...args: Parameters<typeof dispatchLocalRoom>): Promise<void> => {
	const [room, frame] = args;
	if ('name' in frame || frame.room_seq === undefined) return dispatchLocalRoom(...args);
	const lane = roomTails.get(room) ?? { tail: Promise.resolve(), pending: 0 };
	if (lane.pending >= 128) {
		countMessageMetric('pomelo_room_backlog_reconnect_total');
		for (const { ws } of Object.values(ChatRooms[room] || {}))
			if (ws.readyState === 1) ws.close(1013, 'room backlog, reconnect for history');
		return;
	}
	lane.pending++;
	roomTails.set(room, lane);
	const task = lane.tail.then(() => dispatchLocalRoom(...args));
	lane.tail = task.catch(() => undefined);
	try { await task; }
	finally {
		if (!--lane.pending) roomTails.delete(room);
	}
};

const dispatchLocalRoom = async (
	room: string,
	message: OutboundMessage | ReadReceiptFrame | MessageUpdatedFrame | ResyncFrame,
	persistedAt?: number,
	checkActive: () => void = () => undefined
): Promise<void> => {
	const subscriptions = Object.entries(ChatRooms[room] || {});
	let members: Set<string> | undefined, sessions: Set<WebSocket> | undefined;
	if (subscriptions.length >= 16 && subscriptions.every(([, item]) => item.type === 'group')) {
		checkActive();
		try {
			[members, sessions] = await Promise.all([authorizedGroupMembers(room, subscriptions.map(([, item]) => item.userId)), validateSessionSockets(subscriptions.map(([, item]) => item.ws))]);
		} catch {
			checkActive();
			for (const [, { ws }] of subscriptions) if (ws.readyState < 2) ws.close(1013, 'room authorization unavailable');
			return;
		}
		checkActive();
	}
	await forEachConcurrent(
		subscriptions,
		16,
		async ([key, subscription]) => {
			const { ws, userId, type } = subscription;
			try {
				checkActive();
				if (sessions ? !sessions.has(ws) : !(await validateSessionSocket(ws))) return;
				checkActive();
				if ('name' in message && message.name === 'read_receipt' && type !== 'private') return;
				const authorized = members ? members.has(String(userId)) : await authorizeChatRoom(userId, room, type);
				checkActive();
				if (!authorized) {
					if (ChatRooms[room]?.[key] === subscription) {
						delete ChatRooms[room][key];
						if (!Object.keys(ChatRooms[room]).length) delete ChatRooms[room];
					}
					if (ws.readyState < 2) ws.close(4003, 'room access revoked');
					return;
				}
				if (ws.readyState !== 1) return;
				const sequence = !('name' in message) ? message.room_seq : undefined;
				const previous = lastDeliveredSequence.get(ws);
				if (sequence !== undefined && previous !== undefined && sequence <= previous) {
					if (sequence < previous) {
						countMessageMetric('pomelo_room_late_sequence_total');
						sendFrame(ws, { name: 'resync', fromSeq: Math.max(0, sequence - 1) });
					}
					return;
				}
				if (sequence !== undefined && previous !== undefined && sequence > previous + 1) {
					countMessageMetric('pomelo_room_sequence_gap_total');
					sendFrame(ws, { name: 'resync', fromSeq: previous });
				}
				const receipt =
					!('name' in message) && message.id && String(message.sender_id) !== String(userId)
						? trackDelivery(ws, persistedAt)
						: undefined;
				sendFrame(ws, receipt ? { ...message, receipt } : message);
				if (sequence !== undefined) lastDeliveredSequence.set(ws, sequence);
			} catch (err: unknown) {
				const messageText = err instanceof Error ? err.message : String(err);
				console.error('[message] send failed room=%s key=%s: %s', room, key, messageText);
				try {
					checkActive();
				} catch {
					return;
				}
				// Fail closed, but force history recovery even if this was the last message.
				if (ws.readyState < 2) ws.close(1013, 'room authorization unavailable');
			}
		}
	);
};

const publishRoomMessage = async (
	room: string,
	message: OutboundMessage | ReadReceiptFrame | MessageUpdatedFrame | ResyncFrame,
	persistedAt?: number
): Promise<boolean> =>
	publishFanout(roomChannel(room), { instanceId: INSTANCE_ID, room, message, persistedAt });

export const publishReadReceipt = async (frame: ReadReceiptFrame): Promise<void> => {
	await sendLocalRoom(frame.room, frame);
	await publishRoomMessage(frame.room, frame);
};

// Share a single SUBSCRIBE acknowledgement among concurrent joins. Retain
// the channel until the last socket closes, even if its join is still pending.
const subscriptions = new Map<string, { count: number; ready: Promise<unknown> }>();
export const joinRoomFanout = async (room: string, ws: WebSocket) => {
	const connection = subscriber;
	if (!connection) throw new Error('Room subscriber unavailable');
	const channel = roomChannel(room);
	const entry = subscriptions.get(room) ?? { count: 0, ready: connection.subscribe(channel) };
	entry.count++;
	subscriptions.set(room, entry);
	ws.once('close', () => {
		if (--entry.count || subscriptions.get(room) !== entry) return;
		subscriptions.delete(room);
		void connection.unsubscribe(channel).catch(error => console.error('[message] unsubscribe:', error));
	});
	await entry.ready;
};

export const subscribeRoomFanout = async (): Promise<void> => {
	if (subscriber) return;
	subscriber = better_chat.duplicate();
	better_chat.on('end', onRedisEnd);
	subscriber.on('error', err =>
		console.error('[message] redis fanout subscriber error:', err.message)
	);
	const connection = subscriber;
	connection.on('close', () => { if (subscriber === connection) subscribed = false; });
	connection.on('ready', () => {
		void (async () => {
			// Wait for SUBSCRIBE acknowledgement before taking a history snapshot.
			const rooms = [...subscriptions.keys()];
			for (let offset = 0; offset < rooms.length; offset += 256) {
				const channels = rooms.slice(offset, offset + 256).filter(room => subscriptions.has(room)).map(roomChannel);
				if (channels.length) await connection.subscribe(...channels);
			}
			if (subscriber !== connection) return;
			subscribed = true;
			for (const room of Object.values(ChatRooms)) {
				for (const { ws } of Object.values(room)) {
					if (await validateSessionSocket(ws)) sendFrame(ws, { name: 'resync' });
				}
			}
		})().catch(err => {
			console.error('[message] resync failed:', err);
			if (subscriber === connection) connection.disconnect(true);
		});
	});
	subscriber.on('message', (_channel, raw) => {
		try {
			const payload = JSON.parse(raw) as FanoutPayload;
			if (!payload || payload.instanceId === INSTANCE_ID || !payload.room || _channel !== roomChannel(payload.room) || !payload.message)
				return;
			void sendLocalRoom(payload.room, payload.message, payload.persistedAt).catch(err =>
				console.error('[message] delivery:', err)
			);
		} catch (err: unknown) {
			const messageText = err instanceof Error ? err.message : String(err);
			console.error('[message] redis fanout parse failed:', messageText);
		}
	});
	// Keep the connection in subscriber mode even when all rooms are empty.
	await connection.subscribe(channelPrefix + 'gateway:' + INSTANCE_ID);
	subscribed = true;
};

// A poisoned payload must not block its room forever. Keep the head leased
// until every gateway has been asked to recover from durable history.
export const recoverRoomMessage = async (
	room: string, sequence: number, context: OutboxDeliveryContext
) => {
	if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid recovery sequence');
	const frame: ResyncFrame = { name: 'resync', fromSeq: sequence - 1 };
	await context.assertLease();
	if (!(await publishRoomMessage(room, frame))) throw new Error('Recovery publish rejected');
	await context.assertLease();
	await sendLocalRoom(room, frame, undefined, context.checkActive);
};

const notifyGroup = async (
	groupId: UserId, senderId: UserId, checkActive: () => void,
	notice?: Parameters<typeof notifyChatListUsers>[2]
) => {
	// The index only narrows candidates. SQL membership and the current
	// connection lease are still checked for every recipient.
	checkActive();
	const online = await fanoutPublisher.zrange('pomelo:online-users', 0, 256);
	checkActive();
	if (online.length && online.length <= 256) {
		const members = await readModel.onlineGroupRecipients(groupId, senderId, online);
		checkActive();
		return notifyChatListUsers(members.map(member => member.username), checkActive, notice);
	}
	let cursor = 0;
	for (;;) {
		checkActive();
		const members = await readModel.listGroupDeliveryRecipients<Array<{ user_id: number; username: string }>>(
			[groupId, senderId, cursor]
		);
		checkActive();
		await notifyChatListUsers(members.map(member => member.username), checkActive, notice);
		if (members.length < 256) return;
		cursor = members[members.length - 1].user_id;
	}
};

export const startMessageDelivery = async () => {
	if (fanoutPublisher.status === 'wait' || fanoutPublisher.status === 'end')
		await fanoutPublisher.connect();
	if (servesChat) {
		await subscribeRoomFanout();
		startDeliveryObservation();
	}
	if (!runsDelivery) return;
	startRecallDelivery(async (id, context) => {
		const [row] = await readModel.loadMessageForDelivery<Array<HistoryMessageRow & { type: ChatType }>>([id]);
		if (!row) return;
		const frame: MessageUpdatedFrame = { name: 'message_updated', room: row.room, message: formatHistoryMessages([row])[0] };
		await context.assertLease();
		await publishRoomMessage(row.room, frame);
		await context.assertLease();
		await sendLocalRoom(row.room, frame, undefined, context.checkActive);
		await context.assertLease();
		if (row.type === 'group') {
			await notifyGroup(row.receiver_id, row.sender_id, context.checkActive);
		} else await NotificationUser({ receiver_id: row.receiver_id, name: 'chatList' }, context.checkActive);
	});
	startMessageOutbox(async (id, context: OutboxDeliveryContext) => {
		const rows = await readModel.loadMessageForDelivery<
			HistoryMessageRow[] & Array<{ type: ChatType }>
		>([id]);
		if (!rows.length) return;
		const row = rows[0];
		const persistedAt = new Date(row.created_at).getTime();
		const notice = { id, room: row.room, senderId: Number(row.sender_id), createdAt: persistedAt };
		if (context.recoverFromHistory) {
			await recoverRoomMessage(row.room, Number(row.room_seq || row.id), context);
		} else {
			const outbound = formatHistoryMessages(rows)[0];
			await context.assertLease();
			if (!(await publishRoomMessage(row.room, outbound, persistedAt))) throw new Error('Fanout sequence rejected; message remains pending');
			await context.assertLease();
			await sendLocalRoom(row.room, outbound, persistedAt, context.checkActive);
		}
		await context.assertLease();
		try {
			if (row.type === 'group') {
				await notifyGroup(row.receiver_id, row.sender_id, context.checkActive, notice);
			} else
				await NotificationUser(
					{ receiver_id: row.receiver_id, name: 'chatList', notice },
					context.checkActive
				);
		} catch (error) {
			// A broken secondary notification must not poison the recovery path too.
			if (!context.recoverFromHistory) throw error;
			context.checkActive();
			console.error('[message] chat list notification failed after resync', id, error);
		}
	});

	enableMessageOutbox();
	await startOutboxWakeups();
};
export const stopMessageDelivery = async () => {
	await Promise.all([stopRecallDelivery(), stopMessageOutbox()]);
	stopDeliveryObservation();
	better_chat.off('end', onRedisEnd);
	subscribed = false;
	subscriptions.clear();
	subscriber?.disconnect();
	subscriber = undefined;
	fanoutPublisher.disconnect();
};

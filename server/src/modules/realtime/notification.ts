import { getUsernameById } from '../identity/public';
import { validateSessionSocket, validateSessionSockets } from './session-sockets';
import { better_chat } from '../../infrastructure/redis';
import { getNotificationSocket, notificationUsers } from './connections';
import { sendSocketFrame } from './socket-send';
import { fanoutPublisher } from './fanout-publisher';

const channel = `${process.env.REDIS_KEY_PREFIX || ''}pomelo:notifications`;
export const notificationInstance = `${process.pid}-${Math.random()}`;
const instance = notificationInstance;
const targetChannel = (lease: string) => {
	const separator = lease.indexOf(':');
	// Old leases have no gateway identifier during an upgrade.
	return separator > 0 ? channel + ':' + lease.slice(0, separator) : channel;
};
let subscriber: ReturnType<typeof better_chat.duplicate> | undefined;
const onRedisEnd = () => subscriber?.disconnect();
const sendLocal = async (
	username: string,
	data: NotificationData,
	checkActive?: () => void
): Promise<void> => {
	const ws = getNotificationSocket(username);
	if (ws && (await validateSessionSocket(ws))) {
		checkActive?.();
		sendSocketFrame(ws, data);
	}
};
const sendLocalBatch = async (
	usernames: string[], data: NotificationData, checkActive?: () => void
): Promise<void> => {
	const sockets = usernames.flatMap(username => {
		const ws = getNotificationSocket(username);
		return ws && ws.readyState === 1 ? [ws] : [];
	});
	if (!sockets.length) return;
	checkActive?.();
	const allowed = await validateSessionSockets(sockets);
	for (const ws of allowed) {
		checkActive?.();
		sendSocketFrame(ws, data);
	}
};

/** Resolve leases in batches and send only to gateways with online recipients. */
export const notifyChatListUsers = async (
	usernames: string[], checkActive: () => void, notice?: { id: number; room: string; senderId: number; createdAt: number }
): Promise<void> => {
	const unique = [...new Set(usernames)];
	const data = { name: 'chatList', ...(notice ? { notice } : {}) };
	for (let offset = 0; offset < unique.length; offset += 256) {
		const batch = unique.slice(offset, offset + 256);
		checkActive();
		if (fanoutPublisher.status !== 'ready') throw new Error('Message publisher unavailable');
		const leases = await fanoutPublisher.mget(...batch.map(name => `presence:${name}`));
		checkActive();
		const routes = new Map<string, string[]>();
		leases.forEach((lease, index) => {
			if (!lease) return;
			const target = targetChannel(lease);
			const names = routes.get(target) ?? [];
			names.push(batch[index]);
			routes.set(target, names);
		});
		for (const [target, names] of routes) {
			checkActive();
			if (target !== channel + ':' + instance)
				await fanoutPublisher.publish(target, JSON.stringify({ instance, usernames: names, data }));
			if (target === channel || target === channel + ':' + instance)
				await sendLocalBatch(names, data, checkActive);
		}
	}
};
let subscribed = false;
export const notificationReady = () => subscribed && subscriber?.status === 'ready';
export const startNotificationDelivery = async () => {
	if (subscriber) return;
	const connection = better_chat.duplicate();
	subscriber = connection;
	better_chat.on('end', onRedisEnd);
	connection.on('error', err => console.error('[notification] subscriber:', err.message));
	connection.on('message', (_channel, raw) => {
		try {
			const event = JSON.parse(raw) as {
				instance: string;
				username: string;
				usernames?: string[];
				data: NotificationData;
			};
			if (event.instance !== instance)
				void (event.usernames
					? sendLocalBatch(event.usernames, event.data)
					: sendLocal(event.username, event.data)).catch(err =>
					console.error('[notification] delivery:', err)
				);
		} catch {
			console.error('[notification] invalid event');
		}
	});
	try {
		await connection.subscribe(channel, channel + ':' + instance);
		subscribed = true;
		connection.on('close', () => { if (subscriber === connection) subscribed = false; });
		connection.on('ready', () => {
			void (async () => {
				await connection.subscribe(channel, channel + ':' + instance);
				if (subscriber !== connection) return;
				subscribed = true;
				const users = notificationUsers();
				for (let i = 0; i < users.length; i += 256) {
					if (subscriber !== connection) return;
					await sendLocalBatch(users.slice(i, i + 256), { name: 'notification_resync' });
				}
			})().catch(error => {
				console.error('[notification] resubscribe failed:', error);
				if (subscriber === connection) connection.disconnect(true);
			});
		});
	} catch (error) {
		stopNotificationDelivery();
		throw error;
	}
};
export const stopNotificationDelivery = () => {
	subscribed = false;
	better_chat.off('end', onRedisEnd);
	subscriber?.disconnect();
	subscriber = undefined;
};

interface NotificationData {
	receiver_username?: string;
	receiver_id?: number | string;
	[name: string]: unknown;
}

// 通知对方（传入receiver_username或者receiver_id）
export const NotificationUser = async (
	data: NotificationData,
	checkActive?: () => void
): Promise<void> => {
	// 接收者
	let receiver_username = data.receiver_username;
	if (!receiver_username) {
		receiver_username =
			data.receiver_id === undefined ? undefined : await getUsernameById(data.receiver_id);
	}
	if (receiver_username) {
		checkActive?.();
		const publisher = checkActive ? fanoutPublisher : better_chat;
		if (checkActive && publisher.status !== 'ready')
			throw new Error('Message publisher unavailable');
		const lease = await publisher.get(`presence:${receiver_username}`);
		checkActive?.();
		if (!lease) return;
		const target = targetChannel(lease);
		if (target !== channel + ':' + instance) await publisher.publish(
			target,
			JSON.stringify({ instance, username: receiver_username, data })
		);
		checkActive?.();
		if (target === channel || target === channel + ':' + instance)
			await sendLocal(receiver_username, data, checkActive);
	}
};

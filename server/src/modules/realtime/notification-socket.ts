import * as crypto from 'crypto';
import type { Request } from 'express';
import type { WebSocket } from 'ws';
import { better_chat } from '../../infrastructure/redis';
import { verifyTokenWithSession } from '../identity/public';
import { updateContactPresence, presenceObservers } from '../social/public';
import { NotificationUser, notificationInstance } from './notification';
import { registerNotificationSocket, removeNotificationSocket } from './connections';
import { registerSessionSocket, validateSessionSocket } from './session-sockets';
// A previous gateway must never overwrite its replacement on heartbeat.
const onlineIndex = 'pomelo:online-users';
const indexLease = `
	local now = tonumber(ARGV[3])
	redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - 1)
	redis.call('ZADD', KEYS[2], now + 30, ARGV[2])
	redis.call('EXPIRE', KEYS[2], 60)`;
export const renewPresence = async (username: string, lease: string, id?: string) => better_chat.eval(
	`local lease = redis.call('GET', KEYS[1])
	if not lease then return -1 end
	if lease ~= ARGV[1] then return 0 end
	if ARGV[2] ~= '' then ${indexLease} end
	return redis.call('EXPIRE', KEYS[1], 30)`,
	2, `presence:${username}`, onlineIndex, lease, id || '', (await better_chat.time())[0]
);

export const initUserNotification = async (ws: WebSocket, req: Request): Promise<void> => {
	try {
		const url = req.url!.split('?')[1];
		const params = new URLSearchParams(url);
		const curUsername = params.get('username') || '';
		const notifyObservers = async () => {
			const observers = await presenceObservers(curUsername);
			await Promise.all(
				observers.map(({ username }) =>
					NotificationUser({ receiver_username: username, name: 'friendList' })
				)
			);
		};
		const token =
			String(req.headers['sec-websocket-protocol'] || '')
				.split(',')
				.map(value => value.trim())
				.find(value => value !== 'pomelo-token') || '';
		// 校验 token
		const decoded = await verifyTokenWithSession(token);
		if (!decoded || decoded.username !== curUsername) {
			ws.send(JSON.stringify({ name: 'error', message: '认证失败' }));
			ws.close(4001, 'unauthorized');
			return;
		}
		registerSessionSocket(ws, curUsername, token, verifyTokenWithSession);
		const presenceLease = notificationInstance + ':' + crypto.randomUUID();
		await better_chat.eval(`${indexLease}
			return redis.call('SET', KEYS[1], ARGV[1], 'EX', 30)`,
			2, `presence:${curUsername}`, onlineIndex, presenceLease, String(decoded.id), (await better_chat.time())[0]);
		let present = true;
		const heartbeat = setInterval(() => {
			void validateSessionSocket(ws)
				.then(async valid => {
					if (!valid || !present || ws.readyState !== 1) return;
					const renewed = await renewPresence(curUsername, presenceLease, String(decoded.id));
					if (present && ws.readyState === 1) {
						if (renewed === -1) ws.close(1013, 'presence expired');
						if (renewed === 0) ws.close(4004, 'presence replaced');
					}
				})
				.catch(err => console.error('[auth] presence:', err));
		}, 15000);
		heartbeat.unref();
		const cleanupPresence = async () => {
			present = false;
			clearInterval(heartbeat);
			const removed = await better_chat
				.eval(
					"if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('ZREM', KEYS[2], ARGV[2]); return redis.call('DEL', KEYS[1]) end return 0",
					2,
					`presence:${curUsername}`, onlineIndex,
					presenceLease, String(decoded.id)
				)
				.catch(err => console.error('[auth] presence cleanup:', err));
			if (removed === 1) {
				await updateContactPresence(curUsername, 'offline').catch(err =>
					console.error('[auth] offline update:', err)
				);
				await notifyObservers().catch(err => console.error('[auth] notification:', err));
			}
		};
		if (ws.readyState !== 1) {
			await cleanupPresence();
			return;
		}
		registerNotificationSocket(curUsername, ws, cleanupPresence);
		ws.send(JSON.stringify({ name: 'notification_ready' }));
		void notifyObservers().catch(err => console.error('[auth] notification:', err));

		ws.on('close', () => {
			removeNotificationSocket(curUsername, ws);
		});

		ws.on('error', (err: Error) => {
			console.error(`[通知管道] 连接出错 username=${curUsername}:`, err.message);
		});
		await updateContactPresence(curUsername, 'online');
	} catch (err) {
		console.error('[auth] notification channel failed:', err);
		ws.close(4001, 'notification channel unavailable');
	}
};

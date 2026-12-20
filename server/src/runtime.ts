import { runsDelivery, servesChat, servesAssistant } from './shared/process-role';
import { better_chat } from './infrastructure/redis';
import { startUploadCleanup, stopUploadCleanup } from './modules/files/public';
import { startMessagePressure, stopMessagePressure } from './modules/messaging/public';
import { startSessionSubscription, stopSessionSubscription } from './modules/realtime/public';
import { startNotificationDelivery, stopNotificationDelivery } from './modules/realtime/public';
import { stopNotificationConnections } from './modules/realtime/public';
import { startSessionChecks, stopSessionChecks } from './modules/realtime/public';
import { rtcCalls } from './composition';
const { startCallTimeouts, stopCallTimeouts } = rtcCalls;
import { startMessageDelivery, stopMessageDelivery } from './modules/realtime/message-delivery';
import { externalMcpManager } from './modules/assistant/public';
import { startAssistantMaintenance, stopAssistantMaintenance } from './modules/assistant/public';

import { messageWorkerReady, recallWorkerReady, pressureReady } from './modules/messaging/public';
import { notificationReady, roomFanoutReady, sessionReady } from './modules/realtime/public';
import { expireLegacyFences, fanoutPublisher } from './modules/realtime/fanout-publisher';
import { setMessageGauge } from './infrastructure/message-metrics';

let monitor: ReturnType<typeof setInterval> | undefined;
let lastTick = 0;
let previousFailures = '';
export const runtimeFailures = () => {
	const failures: string[] = [];
	if (!running) return ['startup'];
	if (Date.now() - lastTick > 10000) failures.push('event_loop');
	if (!pressureReady()) failures.push('pressure_sample');
	if (servesChat) {
		if (!sessionReady()) failures.push('sessions');
		if (!notificationReady()) failures.push('notifications');
		if (!roomFanoutReady()) failures.push('rooms');
	}
	if (runsDelivery) {
		if (fanoutPublisher.status !== 'ready') failures.push('publisher');
		if (!messageWorkerReady()) failures.push('messages');
		if (!recallWorkerReady()) failures.push('recalls');
	}
	return failures;
};
const workerHeartbeat = 'pomelo:delivery:heartbeat';
let previousWorkerStatus: boolean | undefined;
const monitorDelivery = async (healthy: boolean) => {
	if (runsDelivery) {
		if (healthy && !servesChat) await better_chat.set(workerHeartbeat, '1', 'EX', 10);
		await expireLegacyFences();
	} else if (servesChat) {
		// Report missing consumers without making gateway startup depend on them.
		const available = !!(await better_chat.exists(workerHeartbeat));
		setMessageGauge('pomelo_delivery_worker_available', Number(available));
		if (previousWorkerStatus !== available) console.warn('[health] worker', available ? 'available' : 'missing');
		previousWorkerStatus = available;
	}
};
const monitorRuntime = () => {
	const failures = runtimeFailures().join(',');
	void monitorDelivery(!failures).catch(error => console.error('[health] delivery monitor:', error));
	setMessageGauge('pomelo_runtime_ready', failures ? 0 : 1);
	setMessageGauge('pomelo_event_loop_delay_seconds', Math.max(0, Date.now() - lastTick - 2000) / 1000);
	lastTick = Date.now();
	if (failures !== previousFailures) console.warn('[health]', failures || 'recovered');
	previousFailures = failures;
};

let starting: Promise<void> | undefined;
let stopping: Promise<void> | undefined;
let running = false;

/** Entry points own all subscriptions and periodic work; imports open no sockets. */
export const startBackgroundServices = async () => {
	if (stopping) await stopping;
	if (running) return;
	if (starting) return starting;
	starting = (async () => {
		try {
			if (better_chat.status === 'wait' || better_chat.status === 'end')
				await better_chat.connect();
			await startMessagePressure();
			if (servesChat) {
				await startSessionSubscription();
				await startNotificationDelivery();
				startSessionChecks();
				startUploadCleanup();
				startCallTimeouts();
			}
			if (servesAssistant) startAssistantMaintenance();
			if (servesChat || runsDelivery) await startMessageDelivery();
			running = true;
			lastTick = Date.now();
			monitor = setInterval(monitorRuntime, 2000);
			monitor.unref();
		} catch (error) {
			await dispose();
			throw error;
		}
	})();
	try {
		await starting;
	} finally {
		starting = undefined;
	}
};
const dispose = async () => {
	clearInterval(monitor);
	running = false;
	await stopUploadCleanup();
	await stopAssistantMaintenance();
	await stopMessagePressure();
	const workers = await Promise.allSettled([stopCallTimeouts(), stopMessageDelivery()]);
	const sockets = await Promise.allSettled([stopNotificationConnections(), stopSessionChecks()]);
	stopNotificationDelivery();
	stopSessionSubscription();
	await externalMcpManager.close();
	const failures = [...workers, ...sockets].filter(
		(result): result is PromiseRejectedResult => result.status === 'rejected'
	);
	if (failures.length)
		throw new Error(
			`Background cleanup failed: ${failures.map(result => String(result.reason)).join('; ')}`
		);
};
export const stopBackgroundServices = async () => {
	if (stopping) return stopping;
	stopping = (async () => {
		if (starting) await starting.catch(() => undefined);
		await dispose();
	})();
	try {
		await stopping;
	} finally {
		stopping = undefined;
	}
};

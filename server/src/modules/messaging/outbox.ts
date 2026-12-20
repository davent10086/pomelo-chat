import { better_chat } from '../../infrastructure/redis';
import { runsDelivery } from '../../shared/process-role';
import * as repository from './repository';
import { randomUUID } from 'crypto';
import { withTransaction } from '../../infrastructure/database-query';
import { countMessageMetric, setMessageGauge } from '../../infrastructure/message-metrics';
import { boundedInteger } from '../../shared/validation';
import type { OutboxDeliveryContext } from './contracts';

const LEASE_SECONDS = 60;
type DeliveryHandler = (id: number, context: OutboxDeliveryContext) => Promise<void>;
type WriteResult = { affectedRows: number };
export interface OutboxQueue {
	name: string;
	pollMs: number;
	concurrency: number;
	claimNext: (token: string, leaseSeconds: number) => Promise<number | { id: number; recoverFromHistory: boolean } | undefined>;
	renew: (id: number, token: string, leaseSeconds: number) => Promise<WriteResult>;
	complete: (id: number, token: string) => Promise<WriteResult>;
	retry: (id: number, token: string) => Promise<unknown>;
	maintain?: () => Promise<void>;
}

const messageQueue: OutboxQueue = {
	name: 'outbox',
	pollMs: 2000,
	concurrency: 8,
	claimNext: (token, leaseSeconds) => withTransaction(async query => {
		const [pending] = await repository.lockAvailableOutboxHead<Array<{ message_id: number; failed_at: Date | null }>>([1], query);
		if (!pending) return;
		await repository.claimOutboxRows([token, leaseSeconds, [pending.message_id]], query);
		return { id: pending.message_id, recoverFromHistory: !!pending.failed_at };
	}),
	renew: (id, token, leaseSeconds) => repository.renewOutboxLease([leaseSeconds, id, token]),
	complete: (id, token) => repository.completeOutboxClaim([id, token]),
	retry: (id, token) => repository.retryOutboxClaim([id, token]),
	maintain: async () => {
		await repository.pruneDeliveredOutbox(boundedInteger('MESSAGE_OUTBOX_RETENTION_DAYS', 7));
		setMessageGauge('pomelo_outbox_failed', Number((await repository.countFailedOutbox())[0]?.total || 0));
	}
};

const positiveMilliseconds = (value: unknown, fallback: number): number =>
	Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;

const bounded = async (work: Promise<unknown>, milliseconds: number): Promise<void> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			work,
			new Promise<void>(resolve => {
				timer = setTimeout(resolve, milliseconds);
			})
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
};

/** At-least-once delivery. Each queue defines which pending records can be claimed. */
export class MessageOutboxWorker {
	private active = false;
	private lastPoll = 0;
	isHealthy() {
		return this.active && Date.now() - this.lastPoll < this.deliveryTimeoutMs + 10000;
	}
	private inFlight?: Promise<void>;
	private requested = false;
	private nextMaintenance = Date.now() + 60000;
	private timer?: ReturnType<typeof setInterval>;
	private readonly controllers = new Set<AbortController>();
	private readonly deliveryTimeoutMs: number;
	private readonly shutdownTimeoutMs: number;

	constructor(
		private readonly deliver: DeliveryHandler,
		options: { deliveryTimeoutMs?: number; shutdownTimeoutMs?: number } = {},
		private readonly queue: OutboxQueue = messageQueue
	) {
		this.deliveryTimeoutMs = positiveMilliseconds(
			options.deliveryTimeoutMs ?? process.env.MESSAGE_OUTBOX_DELIVERY_TIMEOUT_MS,
			45000
		);
		this.shutdownTimeoutMs = positiveMilliseconds(options.shutdownTimeoutMs, 5000);
	}

	start(): void {
		if (this.active) return;
		this.active = true;
		this.lastPoll = Date.now();
		this.timer = setInterval(() => void this.flush(), this.queue.pollMs);
		this.timer.unref();
	}

	flush(): Promise<void> {
		if (!this.active) return Promise.resolve();
		this.requested = true;
		if (this.inFlight) return this.inFlight;
		this.inFlight = this.drainRequested().finally(() => {
			this.inFlight = undefined;
			// A write can arrive after a lane's empty snapshot but before this drain ends.
			// Preserve that wake-up rather than making it wait for the periodic poll.
			if (this.active && this.requested) return this.flush();
		});
		return this.inFlight;
	}

	private async drainRequested(): Promise<void> {
		do {
			this.requested = false;
			await this.drain();
		} while (this.active && this.requested);
	}

	private async drain(): Promise<void> {
		if (this.queue.maintain && Date.now() >= this.nextMaintenance) {
			this.nextMaintenance = Date.now() + 60000;
			try {
				await this.queue.maintain();
			} catch (error) { console.error(`[message:${this.queue.name}] maintenance:`, error); }
		}
		// Probe once for idle queues. Each claimed room can open another
		// lane before delivery starts, up to the configured concurrency.
		await this.drainLane(this.queue.concurrency);
	}

	private async drainLane(remaining: number): Promise<void> {
		let next: Promise<void> | undefined;
		try {
			while (this.active) {
				const token = randomUUID();
				const claim = await this.queue.claimNext(token, LEASE_SECONDS);
				this.lastPoll = Date.now();
				setMessageGauge(`pomelo_${this.queue.name}_last_poll_seconds`, this.lastPoll / 1000);
				if (claim === undefined) break;
				if (!next && remaining > 1)
					next = this.drainLane(remaining - 1).finally(() => { next = undefined; });
				const { id, recoverFromHistory } = typeof claim === 'number'
					? { id: claim, recoverFromHistory: false }
					: claim;
				await this.deliverClaim(id, token, recoverFromHistory);
			}
		} catch (error) {
			console.error(`[message:${this.queue.name}] recovery failed:`, error);
		} finally {
			await next;
		}
	}

	private async deliverClaim(id: number, token: string, recoverFromHistory: boolean): Promise<void> {
		const controller = new AbortController();
		this.controllers.add(controller);
		let deadline = performance.now() + LEASE_SECONDS * 1000;
		let renewal: Promise<void> | undefined;
		const loseLease = () => {
			const error = new Error('Outbox lease lost');
			controller.abort(error);
			return error;
		};
		const checkActive = () => {
			if (!this.active) controller.abort(new Error('Outbox stopping'));
			if (performance.now() >= deadline) loseLease();
			controller.signal.throwIfAborted();
		};
		const assertLease = (): Promise<void> => {
			checkActive();
			return (renewal ||= (async () => {
				const started = performance.now();
				try {
					const result = await this.queue.renew(id, token, LEASE_SECONDS);
					checkActive();
					if (result.affectedRows !== 1) throw loseLease();
					// Conservative deadline: time spent waiting for SQL never extends local authority.
					deadline = started + LEASE_SECONDS * 1000;
					checkActive();
				} catch (error) {
					controller.abort(error);
					throw error;
				}
			})().finally(() => {
				renewal = undefined;
			}));
		};
		let onAbort: () => void = () => undefined;
		const aborted = new Promise<never>((_resolve, reject) => {
			onAbort = () => reject(controller.signal.reason);
			controller.signal.addEventListener('abort', onAbort, { once: true });
		});
		const timeout = setTimeout(
			() => controller.abort(new Error('Outbox delivery timed out')),
			this.deliveryTimeoutMs
		);
		const heartbeat = setInterval(
			() => {
				void Promise.resolve()
					.then(assertLease)
					.catch(error => controller.abort(error));
			},
			(LEASE_SECONDS * 1000) / 3
		);
		heartbeat.unref();
		try {
			await Promise.race([
				aborted,
				(async () => {
					await assertLease();
					await this.deliver(id, { signal: controller.signal, checkActive, assertLease, recoverFromHistory });
					await assertLease();
					const result = await this.queue.complete(id, token);
					if (result.affectedRows !== 1) throw loseLease();
					if (recoverFromHistory) countMessageMetric('pomelo_outbox_history_recovery_total');
					countMessageMetric(`pomelo_${this.queue.name}_dispatch_completed_total`);
				})()
			]);
		} catch (error) {
			controller.abort(error);
			console.error(`[message:${this.queue.name}] delivery failed id=%s`, id, error);
			countMessageMetric(`pomelo_${this.queue.name}_dispatch_errors_total`);
			await bounded(
				this.queue.retry(id, token).catch(retryError => {
					console.error(`[message:${this.queue.name}] retry scheduling failed:`, retryError);
				}),
				this.shutdownTimeoutMs
			);
		} finally {
			clearInterval(heartbeat);
			clearTimeout(timeout);
			controller.signal.removeEventListener('abort', onAbort);
			this.controllers.delete(controller);
		}
	}

	async stop(): Promise<void> {
		this.active = false;
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		for (const controller of this.controllers) controller.abort(new Error('Outbox stopping'));
		await bounded(this.inFlight || Promise.resolve(), this.shutdownTimeoutMs);
	}
}

let worker: MessageOutboxWorker | undefined;
export const startMessageOutbox = (handler: DeliveryHandler): void => {
	worker = new MessageOutboxWorker(handler);
};
export const enableMessageOutbox = (): void => worker?.start();
const wakeChannel = (process.env.REDIS_KEY_PREFIX || '') + 'pomelo:outbox:wake';
let wakeSubscriber: ReturnType<typeof better_chat.duplicate> | undefined;

// Wake-ups only reduce latency. SQL polling still recovers missed notifications.
export const flushMessageOutbox = async (): Promise<void> => {
	if (worker) return worker.flush();
	if (!runsDelivery && better_chat.status === 'ready')
		await better_chat.publish(wakeChannel, '1').catch(() => countMessageMetric('pomelo_outbox_wake_errors_total'));
};
export const startOutboxWakeups = async () => {
	if (wakeSubscriber) return;
	wakeSubscriber = better_chat.duplicate();
	wakeSubscriber.on('error', error => console.error('[outbox] wake subscriber:', error.message));
	wakeSubscriber.on('message', () => void worker?.flush());
	await wakeSubscriber.subscribe(wakeChannel);
	void worker?.flush();
};
export const messageWorkerReady = () => !!worker?.isHealthy();
export const stopMessageOutbox = async (): Promise<void> => {
	await worker?.stop();
	wakeSubscriber?.disconnect();
	wakeSubscriber = undefined;
	worker = undefined;
};

import { claimNextRecall, completeRecall, renewRecallLease, retryRecall } from './repository';
import { MessageOutboxWorker, type OutboxQueue } from './outbox';
import type { OutboxDeliveryContext } from './contracts';

const recallQueue: OutboxQueue = {
	name: 'recall_outbox',
	pollMs: 1000,
	concurrency: 2,
	claimNext: claimNextRecall,
	renew: renewRecallLease,
	complete: completeRecall,
	retry: retryRecall
};

export const createRecallWorker = (deliver: (id: number, context: OutboxDeliveryContext) => Promise<void>) =>
	new MessageOutboxWorker(deliver, {}, recallQueue);

let worker: MessageOutboxWorker | undefined;
export function startRecallDelivery(deliver: (id: number, context: OutboxDeliveryContext) => Promise<void>) {
	if (worker) return;
	worker = createRecallWorker(deliver);
	worker.start();
	void worker.flush();
}
export const recallWorkerReady = () => !!worker?.isHealthy();
export async function stopRecallDelivery() {
	await worker?.stop();
	worker = undefined;
}

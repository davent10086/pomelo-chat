import type { IMessageItem } from '@/components/MessageShow/type';

type Cursor = 'afterSeq' | 'afterEvent';
export interface HistoryPage {
	messages: IMessageItem[];
	hasMore: boolean;
	eventCursor?: number;
	peerReadSeq?: number;
}

interface SyncOptions {
	signal: AbortSignal;
	pull: (cursor: Cursor, after: number) => Promise<HistoryPage>;
	apply: (page: HistoryPage) => void;
	ready: (value: boolean) => void;
	onRetry: () => void;
}

/** Coalesce overlapping requests per cursor without losing a second resync
 * that arrives while an earlier page is in flight. */
export function createHistorySync({ signal, pull, apply, ready, onRetry }: SyncOptions) {
	const pending = new Map<Cursor, number>();
	let active = false, offline = false, version = 0, delay = 1000;
	let timer: ReturnType<typeof setTimeout> | undefined;
	signal.addEventListener('abort', () => clearTimeout(timer));
	const enqueue = (key: Cursor, n: number) => pending.set(key, Math.min(n, pending.get(key) ?? n));

	async function drain() {
		if (active || offline || signal.aborted) return;
		clearTimeout(timer);
		active = true;
		ready(false);
		try {
			while (pending.size && !offline && !signal.aborted) {
				const [key, start] = pending.entries().next().value!;
				pending.delete(key);
				const epoch = version;
				let cursor = start;
				try {
					for (;;) {
						const page = await pull(key, cursor);
						if (signal.aborted) return;
						if (epoch !== version) {
							enqueue(key, start);
							break;
						}
						const next = Number(key === 'afterEvent' ? page.eventCursor : page.messages[page.messages.length - 1]?.room_seq);
						if (page.hasMore && (!Number.isSafeInteger(next) || next <= cursor))
							throw new Error('History cursor did not advance');
						apply(page);
						if (!page.hasMore) break;
						cursor = next;
					}
				} catch {
					enqueue(key, epoch === version ? cursor : start);
					if (signal.aborted || offline) return;
					if (delay === 1000) onRetry();
					timer = setTimeout(() => void drain(), delay);
					delay = Math.min(30000, delay * 2);
					return;
				}
			}
			delay = 1000;
		} finally {
			active = false;
			if (!signal.aborted && !offline && !pending.size) ready(true);
		}
	}

	return {
		request(key: Cursor, after: number) {
			if (signal.aborted || !Number.isSafeInteger(after) || after < 0) return;
			enqueue(key, after);
			return drain();
		},
		resume() {
			offline = false;
			if (pending.size) return drain();
			if (!active && !signal.aborted) ready(true);
		},
		disconnect() {
			version++;
			offline = true;
			clearTimeout(timer);
			if (!signal.aborted) ready(false);
		}
	};
}

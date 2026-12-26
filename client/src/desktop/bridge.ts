import { clearSessionStorage, tokenStorage, userStorage } from '@/utils/storage';

import type { DesktopBridge } from '@pomelo/contracts/desktop';
export type { DesktopAuth, DesktopChat, DesktopSnapshot, AssistantBounds, DesktopBridge } from '@pomelo/contracts/desktop';
declare global { interface Window { pomeloDesktop?: DesktopBridge } }

export const isDesktopAssistant = () => window.location.pathname === '/desktop-assistant';

/** Only the main renderer publishes credentials; microtasks combine token + user writes. */
export async function initializeDesktopSync() {
	const bridge = window.pomeloDesktop;
	if (!bridge || isDesktopAssistant()) return;
	document.documentElement.classList.add('desktop-main-surface', 'pomeloSurface');
	const initial = await bridge.getSnapshot();
	if (initial.auth && !tokenStorage.getItem()) {
		tokenStorage.setItem(initial.auth.token);
		userStorage.setItem(initial.auth.user);
	}
	let queued = false;
	let synchronizedToken = '';
	const publish = () => {
		if (queued) return;
		queued = true;
		queueMicrotask(() => {
			queued = false;
			const token = tokenStorage.getItem(), user = userStorage.getItem();
			void bridge.publishAuth(token && user.id > 0 ? {
				token,
				user: { id: user.id, username: String(user.username || ''), name: String(user.name || ''), avatar: String(user.avatar || ''),
					phone: user.phone || '', signature: user.signature || '', created_at: String(user.created_at || '') }
			} : null).catch(() => console.error('Desktop login synchronization failed'));
		});
	};
	window.addEventListener('pomelo-session-changed', publish);
	bridge.subscribe(snapshot => {
		if (snapshot.auth) synchronizedToken = snapshot.auth.token;
		if (!snapshot.auth && synchronizedToken && tokenStorage.getItem() === synchronizedToken) {
			synchronizedToken = '';
			clearSessionStorage();
			window.location.assign('/login');
		}
	});
	publish();
}

export function invalidateDesktopAuth(token: string) {
	if (window.pomeloDesktop) void window.pomeloDesktop.invalidateAuth(token).catch(() => undefined);
}

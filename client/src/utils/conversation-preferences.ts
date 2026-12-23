import { apiBaseURL } from '@/config';
import { userStorage } from './storage';

export interface ConversationPreferences {
	folder?: string;
	pinned?: boolean;
	muted?: boolean;
	hiddenMessageIds?: number[];
}
const event = 'pomelo-conversation-preferences';
const fallback = new Map<string, ConversationPreferences>();
const key = (room: string, userId = userStorage.getItem().id) =>
	`pomelo-chat.conversation.v1.${encodeURIComponent(apiBaseURL)}.${userId}.${encodeURIComponent(room)}`;
export function readConversationPreferences(room: string, userId?: number): ConversationPreferences {
	const id = key(room, userId);
	if (fallback.has(id)) return fallback.get(id)!;
	try {
		const raw = localStorage.getItem(id);
		const value = raw ? JSON.parse(raw) : {};
		const prefs = value && typeof value === 'object' ? value : {};
		fallback.set(id, prefs);
		return prefs;
	} catch {
		return fallback.get(id) || {};
	}
}
export function writeConversationPreferences(room: string, patch: Partial<ConversationPreferences>) {
	const id = key(room),
		value = { ...readConversationPreferences(room), ...patch };
	fallback.set(id, value);
	try {
		localStorage.setItem(id, JSON.stringify(value));
	} catch {
		/* Keep preferences for this session. */
	}
	window.dispatchEvent(new Event(event));
}
// Invalidate even when the chat list is unmounted (e.g. while viewing contacts).
if (typeof window !== 'undefined')
	window.addEventListener('storage', change => {
		if (change.key && !change.key.startsWith('pomelo-chat.conversation.v1.')) return;
		if (change.key) fallback.delete(change.key);
		else fallback.clear();
		window.dispatchEvent(new Event(event));
	});

export function subscribeConversationPreferences(listener: () => void) {
	window.addEventListener(event, listener);
	return () => window.removeEventListener(event, listener);
}

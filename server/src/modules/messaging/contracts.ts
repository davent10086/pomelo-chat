import type { ChatType, MediaType, UserId, ReadReceiptFrame, ResyncFrame, MessageUpdatedFrame as Update } from '@pomelo/contracts';
export type { ChatType, MediaType, UserId, ReadReceiptFrame, ResyncFrame } from '@pomelo/contracts';
export type MessageUpdatedFrame = Update<OutboundMessage>;

export const HISTORY_PAGE_SIZE = 30;
export const MAX_HISTORY_PAGE_SIZE = 80;
export const MAX_MESSAGE_LENGTH = 10000;
export const normalizeFileName = (value: unknown): string | null => {
	if (value === undefined || value === null) return null;
	if (typeof value !== 'string') throw new Error('Invalid attachment name');
	const name = value.normalize('NFC').trim();
	const hasControl = Array.from(name).some(char => char.charCodeAt(0) < 32 || (char.charCodeAt(0) >= 127 && char.charCodeAt(0) <= 159));
	if (!name || name.length > 255 || hasControl || /[/\\\u202a-\u202e\u2066-\u2069]/u.test(name) || name === '.' || name === '..')
		throw new Error('Invalid attachment name');
	return name;
};

export const isChatType = (value: string): value is ChatType =>
	value === 'private' || value === 'group';
export const isMediaType = (value: unknown): value is MediaType =>
	value === 'text' || value === 'image' || value === 'video' || value === 'file';
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

export interface GroupMembershipRow {
	id: number;
}

export interface FriendMembershipRow {
	user_id: number;
}

export interface GroupMemberRow {
	user_id: number;
}

export interface HistoryMessageRow {
	event_seq?: number;
	recalled_at?: Date | string | null;
	file_name?: string | null;
	id: number;
	client_msg_id: string | null;
	room_seq: number;
	sender_id: UserId;
	receiver_id: UserId;
	content: string;
	room: string;
	media_type: MediaType;
	file_size: number;
	created_at: Date | string;
	avatar: string | null;
}

export interface ChatListItem {
	receiver_id: number;
	name?: string | null;
	receiver_username?: string | null;
	avatar: string | null;
	room: string;
	updated_at: Date | string;
	unreadCount: number;
	lastMessage: string | null;
	type: MediaType;
}

export interface IncomingMessage {
	fileName?: unknown;
	content: string;
	type?: unknown;
	fileSize?: unknown;
	clientMsgId?: unknown;
}

export interface InsertMessage {
	file_name?: string | null;
	conversation_id?: number;
	client_msg_id?: string | null;
	room_seq?: number;
	sender_id: UserId;
	receiver_id: UserId;
	content: string;
	room: string;
	type: ChatType;
	media_type: MediaType;
	file_size: number;
	status: number;
}

export interface OutboundMessage {
	recalled?: boolean;
	file_name?: string | null;
	id?: number;
	client_msg_id?: string | null;
	room_seq?: number;
	sender_id: UserId;
	receiver_id: UserId;
	content: string;
	room?: string;
	avatar?: string | null;
	type?: MediaType;
	file_size?: number | string;
	created_at?: string;
}

export interface FanoutPayload {
	instanceId: string;
	room: string;
	message: OutboundMessage | ReadReceiptFrame | MessageUpdatedFrame | ResyncFrame;
	persistedAt?: number;
}

/** A handler must check again after awaited work, before starting a side effect. */
export interface OutboxDeliveryContext {
	recoverFromHistory?: boolean;
	signal: AbortSignal;
	checkActive(): void;
	assertLease(): Promise<void>;
}

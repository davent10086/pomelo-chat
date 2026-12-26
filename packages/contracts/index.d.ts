/** Shared HTTP and WebSocket wire types. No dependency on either application's runtime. */
export type ChatType = 'private' | 'group';
export type MediaType = 'text' | 'image' | 'video' | 'file';
export type UserId = number | string;

export interface RoomTarget {
	room: string;
	type: ChatType;
}

export interface MarkReadRequest extends RoomTarget {
	roomSeq: number;
}

export interface MarkReadResult {
	room: string;
	read: boolean;
	roomSeq: number;
}

export interface AckFrame {
	name: 'ack';
	id?: number;
	client_msg_id?: string | null;
	room_seq?: number;
}

export interface ReadReceiptFrame {
	name: 'read_receipt';
	room: string;
	userId: UserId;
	roomSeq: number;
}

export interface ResyncFrame {
	name: 'resync';
	fromSeq?: number;
}

export interface HistoryFrame<T> {
	name: 'history';
	messages: T[];
	hasMore?: boolean;
	nextBeforeId?: number;
	eventCursor?: number;
	peerReadSeq?: number;
}

export interface MessageUpdatedFrame<T> {
	name: 'message_updated';
	room: string;
	message: T;
}

export interface ChatErrorFrame {
	name: 'error';
	message: string;
	client_msg_id?: string;
	code?: string;
	retryAfterMs?: number;
	retryable?: boolean;
}

export type ChatControlFrame<T> =
	| AckFrame
	| ReadReceiptFrame
	| ResyncFrame
	| HistoryFrame<T>
	| MessageUpdatedFrame<T>
	| ChatErrorFrame;

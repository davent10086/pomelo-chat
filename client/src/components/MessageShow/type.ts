import { MessageType } from '@/components/ChatTool/type';

/**
 * 组件用到的其它类型定义
 */
// 给右侧显示消息项组件传递的参数类型
export interface IMessageShowProps {
	onRecall?: (message: IMessageItem) => void;
	onQuote?: (message: IMessageItem) => void;
	onForward?: (message: IMessageItem) => void;
	onCancelRetry?: (message: IMessageItem) => void;
	onRetry?: (message: IMessageItem) => void;
	showTime: boolean;
	message: IMessageItem;
}
// 右侧显示消息项的类型 —— 在client\src\pages\Chat\index.tsx中也被引用
export interface IMessageItem {
	assistantActivity?: string[];
	recalled?: boolean;
	file_name?: string | null;
	fileName?: string;
	id?: number;
	client_msg_id?: string | null;
	clientMsgId?: string;
	event_seq?: number;
	room_seq?: number;
	read?: boolean;
	failureReason?: string;
	status?: 'pending' | 'sent' | 'failed';
	sender_id: number;
	sender_name?: string;
	receiver_id: number;
	content: string;
	room: string;
	avatar: string;
	type: MessageType;
	file_size: string | null;
	created_at: Date;
}
// 给消息展示组件传递的参数类型
export interface IChatContentProps {
	assistantActivity?: string[];
	fileName?: string | null;
	messageType: MessageType;
	messageContent: string;
	fileSize?: string | null;
}
// 图片/视频的信息（类型，URL，尺寸）
export interface IMediaInfo {
	type: 'image' | 'video';
	url: string;
	size: { width: number; height: number };
}

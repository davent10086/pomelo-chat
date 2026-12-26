/**
 * 接口参数类型定义
 */
// 获取好友列表接口参数类型
export interface IGroupMemberParams {
	groupId: number;
	room: string;
}
// 获取群聊成员列表接口返回数据类型
export interface IGroupMember {
	user_id: number;
	avatar: string;
	username: string;
	name: string;
	nickname: string;
	created_at: string;
	lastMessageTime: string;
}

/**
 * 组件中用到的其它类型定义
 */
// 消息类型目前分为 text(文本),image(图片),video(视频),file(文件) —— 在 client\src\components\ChatContainer\type.ts 中也被引用
export type { MediaType as MessageType } from '@pomelo/contracts';
import type { MediaType as MessageType } from '@pomelo/contracts';
// 发送消息的类型 —— 在 client\src\pages\chat\index.tsx 中也被引用
export interface ISendMessage {
	fileName?: string;
	clientMsgId?: string;
	sender_id: number;
	receiver_id: number;
	type: MessageType;
	content: string | number[];
	avatar: string;
	fileSize?: number;
}
// 左侧消息列表项类型 —— 在 client\src\pages\chat\index.tsx、client\src\pages\chat\api.ts 中也被引用
export interface IMessageListItem {
	receiver_id: number; // 好友 id / 群聊 id
	name: string; // 接受者备注 / 群聊名称
	receiver_username?: string; // 接受者用户名，有这字段时说明是私聊，否则是群聊
	room: string; // 房间号
	updated_at: Date; // 发送时间
	unreadCount: number; // 未读消息数
	lastMessage: string; // 最后一条消息
	type: string; // 消息类型
	avatar: string; // 接受者头像 / 群聊头像
}
// 给聊天输入工具组件传递的参数类型
export interface IChatToolProps {
	callSlot?: HTMLDivElement | null;
	// 当前选中的对话信息
	curChatInfo: IMessageListItem;
	// 发送消息的回调函数
	sendMessage: (message: ISendMessage, onAccepted?: () => void) => void | Promise<void>;
	// 最近的对话消息（用于上下文理解与补全），数组按时间顺序（旧->新）
	recentMessages?: IMessageItem[];
	// 当前用户画像/配置信息（可选），用于定制化补全风格
	userProfile?: IUserInfo;
	// 从父组件触发插入文本到输入框，id 变化时执行
	externalInsertText?: { id: number; text: string; room: string };
}
export interface ChatToolHandle {
	sendFiles(files: File[]): Promise<void>;
}
import type { IMessageItem } from '@/components/MessageShow/type';
import type { IUserInfo } from '@/utils/storage';

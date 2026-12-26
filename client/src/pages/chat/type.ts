import type { RoomTarget } from '@pomelo/contracts';
import { IGroupChatInfo } from '@/components/CreateGroupChatModal/type';
import { IFriendInfo } from '@/pages/address-book/type';
/**
 * 接口参数类型定义
 */
// 建立 websocket 连接所需要传递的参数类型
export interface IConnectParams extends RoomTarget {
	sender_id: string;
}

/**
 * 组件中用到的其它类型定义
 */
// 给聊天列表组件传递的 props 类型定义
export interface IChatListProps {
	initSelectedChat: IFriendInfo | IGroupChatInfo | null;
}

// M4: Chat 组件通过 forwardRef 暴露给父组件的句柄类型
export interface IChatRef {
	refreshChatList: () => Promise<void> | void;
	scheduleChatListRefresh: () => void;
}

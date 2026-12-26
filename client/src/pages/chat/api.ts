import type { RoomTarget, MarkReadRequest, MarkReadResult } from '@pomelo/contracts';
import { IMessageListItem } from '@/components/ChatTool/type';
import { IMessageItem } from '@/components/MessageShow/type';
import Request from '@/utils/request';

// 获取消息列表
export const getChatList = async (signal?: AbortSignal) => {
	const res = await Request.get<IMessageListItem[]>(`message/chat_list`, { signal });
	return res.data;
};

export const getChatHistory = async (params: RoomTarget & {
	beforeId?: number;
	limit?: number;
}) => {
	const res = await Request.get<{
		messages: IMessageItem[];
		hasMore: boolean;
		nextBeforeId?: number;
	}>('message/history', { params });
	return res.data;
};

export const markChatRead = async (data: MarkReadRequest) => {
	const res = await Request.post<MarkReadRequest, MarkReadResult>('message/read', data);
	return res.data;
};

import request from '@/utils/request';
import type { IMessageItem } from '@/components/MessageShow/type';
import type { MessageType } from '@/components/ChatTool/type';

type Filters = { query: string; beforeId?: number } & (
	| { scope: 'all' }
	| {
			room: string;
			type: 'group' | 'private';
			mediaType?: MessageType;
			since?: string;
			until?: string;
			senderId?: number;
	  }
);
export interface SearchPage {
	messages: IMessageItem[];
	hasMore: boolean;
}

export async function searchMessages(params: Filters, signal: AbortSignal): Promise<SearchPage> {
	const { data } = await request.get<SearchPage>('/message/search', { params, signal });
	if (data.code !== 200) throw new Error('搜索失败');
	return data.data;
}

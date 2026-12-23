import type { IMessageListItem } from '@/components/ChatTool/type';
import { AI_USERNAME } from '@/hooks/useAiAssistant';

export const isGroupChat = (item: IMessageListItem) => !item.receiver_username;
export const isAssistantListItem = (item: IMessageListItem | undefined) => !!item && (item.receiver_username === AI_USERNAME || item.room?.startsWith('ai_'));

import { Modal, Select } from 'antd';
import { useRef, useState } from 'react';
import type { IMessageListItem } from '@/components/ChatTool/type';
import type { IMessageItem } from '@/components/MessageShow/type';
import useShowMessage from '@/hooks/useShowMessage';
import Request from '@/utils/request';
import { isGroupChat, isAssistantListItem } from './conversationType';

export function useMessageActions(
	chatList: IMessageListItem[],
	normalType: 'private' | 'group',
	scheduleChatListRefresh: () => void
) {
	const showMessage = useShowMessage();
	const [forwardMessage, setForwardMessage] = useState<IMessageItem>();
	const [forwardRoom, setForwardRoom] = useState<string>();
	const [forwardBusy, setForwardBusy] = useState(false);
	const forwardKey = useRef('');

	const forward = (message: IMessageItem) => {
		setForwardMessage(message);
		setForwardRoom(undefined);
		forwardKey.current = crypto.randomUUID();
	};

	const markRead = (item: IMessageListItem) => {
		void (async () => {
			const type = isGroupChat(item) ? 'group' : 'private';
			const response = await Request.get<{ messages: IMessageItem[] }>('/message/history', {
				params: { room: item.room, type, limit: 1 }
			});
			if (response.data.code !== 200) throw new Error('获取最新消息失败');
			const sequence = response.data.data.messages[0]?.room_seq || 0;
			const result = await Request.post('/message/read', { room: item.room, type, roomSeq: sequence });
			if (result.data.code !== 200) throw new Error('标记已读失败');
			scheduleChatListRefresh();
		})().catch(error => showMessage('error', error.message));
	};

	const recall = (message: IMessageItem) => {
		Modal.confirm({
			title: '撤回这条消息？',
			content: '可撤回发送后两分钟内的消息。',
			okText: '撤回',
			cancelText: '取消',
			onOk: async () => {
				const result = await Request.post('/message/recall', {
					messageId: message.id,
					room: message.room,
					type: normalType
				});
				if (result.data.code !== 200) {
					showMessage('error', '撤回失败，可能已超过两分钟');
					throw new Error('Recall failed');
				}
				scheduleChatListRefresh();
			}
		});
	};

	const forwardDialog = (
		<Modal
			title="转发文字消息"
			open={!!forwardMessage}
			confirmLoading={forwardBusy}
			okText="确认转发"
			cancelText="取消"
			onCancel={() => {
				if (!forwardBusy) setForwardMessage(undefined);
			}}
			onOk={() => {
				const target = chatList.find(item => item.room === forwardRoom);
				if (!target || !forwardMessage) {
					showMessage('warning', '请选择接收会话');
					return;
				}
				setForwardBusy(true);
				void Request.post('/message/forward', {
					sourceId: forwardMessage.id,
					room: target.room,
					type: isGroupChat(target) ? 'group' : 'private',
					clientMsgId: forwardKey.current
				})
					.then(response => {
						if (response.data.code !== 200) throw new Error(response.data.message || '转发失败');
						showMessage('success', '已转发');
						setForwardMessage(undefined);
						scheduleChatListRefresh();
					})
					.catch(error => showMessage('error', error.message))
					.finally(() => setForwardBusy(false));
			}}
		>
			<Select
				aria-label="转发接收会话"
				placeholder="选择接收会话"
				style={{ width: '100%' }}
				value={forwardRoom}
				disabled={forwardBusy}
				onChange={value => {
					setForwardRoom(value);
					forwardKey.current = crypto.randomUUID();
				}}
				options={chatList
					.filter(item => !isAssistantListItem(item))
					.map(item => ({ value: item.room, label: `${item.name} (${item.receiver_username || '群聊'})` }))}
			/>
			<p style={{ whiteSpace: 'pre-wrap', maxHeight: 200, overflow: 'auto' }}>{forwardMessage?.content}</p>
		</Modal>
	);
	return { forward, forwardDialog, markRead, recall };
}

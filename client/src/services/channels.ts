import { wsBaseURL } from '@/config';
import { tokenStorage } from '@/utils/storage';
import ReconnectingWebSocket from '@/utils/websocket';

type Channel =
	| { kind: 'notifications'; username: string }
	| { kind: 'conversation'; room: string; sender_id: string | number; type: 'private' | 'group' };

// Capture one token per connection generation. The caller owns callbacks and teardown.
export function createChannel(channel: Channel) {
	const token = tokenStorage.getItem();
	const path =
		channel.kind === 'notifications'
			? '/auth/user_channel?username=' + encodeURIComponent(channel.username)
			: '/message/connect_chat?room=' +
				encodeURIComponent(channel.room) +
				'&id=' +
				encodeURIComponent(channel.sender_id) +
				'&type=' +
				channel.type;
	const ws = new ReconnectingWebSocket(
		wsBaseURL + path,
		undefined,
		token ? ['pomelo-token', token] : undefined
	);
	return { ws, token };
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useChatSocket } from './useChatSocket';
import { useHistoryView } from './useHistoryView';
import { useReadReceipt } from './useReadReceipt';
import { mergeMessages } from '@/utils/message-merge';
import { withReadState } from './read-state';

/** All ordinary-chat state stays behind session operations. */
export function useNormalConversation(
	room: string | undefined,
	type: 'private' | 'group',
	userId: number,
	onError: (message: string) => void,
	sourceId?: number
) {
	const session = useChatSocket({ onError });
	const history = useHistoryView(room, type, onError);
	const { locate: locateHistory, reset: resetHistory } = history;
	const [panel, setPanel] = useState<'assistant' | 'review' | 'search' | 'details'>();
	const searchOpen = panel === 'search';
	const [bottomState, setBottomState] = useState<{ room?: string; type?: string; value: boolean }>({
		value: false
	});
	const onAtBottom = useCallback(
		(value: boolean) => setBottomState({ room, type, value }),
		[room, type]
	);
	const { openConversation, leaveConversation } = session;
	useEffect(() => {
		if (!session.synchronized) { resetHistory(); setPanel(undefined); }
	}, [session.synchronized, resetHistory]);
	useEffect(() => {
		setPanel(undefined);
		if (room) openConversation({ room, type, sender_id: String(userId) });
		return leaveConversation;
	}, [room, type, userId, openConversation, leaveConversation]);
	useEffect(() => {
		if (room && sourceId) void locateHistory(sourceId);
	}, [room, sourceId, locateHistory]);
	const messages = useMemo(
		() =>
			mergeMessages(session.historyMsg, session.newMessage).filter(
				message => message.room === room
			),
		[session.historyMsg, session.newMessage, room]
	);
	const view = history.view?.messages.every(message => message.room === room)
		? history.view
		: undefined;
	const sequence = messages.reduce((max, message) => Math.max(max, message.room_seq || 0), 0);
	useReadReceipt(
		room,
		type,
		sequence,
		session.synchronized &&
			bottomState.room === room &&
			bottomState.type === type &&
			bottomState.value &&
			!panel &&
			!view &&
			!history.loading
	);
	const peerReadSeq =
		type === 'private' && session.peerRead.room === room ? session.peerRead.sequence : 0;
	const displayHistory = useMemo(
		() =>
			withReadState(
				view?.messages || session.historyMsg.filter(message => message.room === room),
				room,
				userId,
				peerReadSeq
			),
		[view, session.historyMsg, room, userId, peerReadSeq]
	);
	const displayNew = useMemo(
		() =>
			withReadState(
				view ? [] : session.newMessage.filter(message => message.room === room),
				room,
				userId,
				peerReadSeq
			),
		[view, session.newMessage, room, userId, peerReadSeq]
	);
	const displayMessages = useMemo(
		() => withReadState(view ? mergeMessages(view.messages, messages.filter(message => message.recalled && view.messages.some(item => item.id === message.id))) : messages, room, userId, peerReadSeq),
		[view, messages, room, userId, peerReadSeq]
	);
	const leave = useCallback(() => {
		leaveConversation();
		resetHistory();
		setPanel(undefined);
		setBottomState({ value: false });
	}, [leaveConversation, resetHistory]);
	return {
		messages,
		displayMessages,
		historyMsg: displayHistory,
		newMessage: displayNew,
		locating: !!view,
		focusId: view?.focusId,
		hasAfter: !!view?.hasAfter,
		hasMoreHistory: view ? view.hasBefore : session.hasMoreHistory,
		loading: history.loading || session.historyLoading,
		searchOpen,
		panel, setPanel,
		toggleSearch: () => setPanel(value => value === 'search' ? undefined : 'search'),
		closePanel: () => setPanel(undefined),
		onAtBottom,
		locate: history.locate,
		returnToLatest: history.reset,
		loadOlder: view ? () => history.load('before') : session.loadOlder,
		loadNewer: () => history.load('after'),
		leave,
		send: session.send,
		retry: session.retry,
		cancel: session.cancel
	};
}

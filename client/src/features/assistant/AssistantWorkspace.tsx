import { recipientIntent, type Reference } from './recipient';
import { needsDiscovery, planReview, type Selection } from './reviewScope';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAiAssistant, type AgentAction } from '@/hooks/useAiAssistant';
import AssistantActivity, { updateActivity } from '@/components/AssistantActivity';
import type { IMessageItem } from '@/components/MessageShow/type';
import type { IUserInfo } from '@/utils/storage';
import { needsConversation } from './context';
import Proposal, { type ProposalHandle } from './Proposal';
import type { IMessageListItem } from '@/components/ChatTool/type';
import { RequestScope } from '@/utils/request-scope';
import MessageDraft from '@/features/assistant/MessageDraft';
import './workspace.less';

interface DisplayMessage {
	activity?: string[];
	actions?: AgentAction[];
	target?: string;
	generation?: number;
	id: string;
	role: 'user' | 'assistant';
	text: string;
	source: string;
	status?: 'generating' | 'completed' | 'stopped' | 'error';
	suggestions?: string[];
	draft?: string;
}

interface ChatContext {
	room: string;
	name: string;
	type: 'private' | 'group';
	receiverId: number;
}

export default function AssistantWorkspace({
	user,
	chat,
	expanded,
	onComplete,
	onInsert
}: {
	user: IUserInfo;
	chat: ChatContext | null;
	expanded: boolean;
	onComplete?: () => void;
	onInsert?: (value: string) => void;
}) {
	const reference = useRef<Reference>();
	const previousReview = useRef<Selection>();
	const { generateReply } = useAiAssistant(user);
	const proposal = useRef<ProposalHandle>(null);
	const previousRoom = useRef<string>();
	const field = useRef<HTMLTextAreaElement>(null);
	const [input, setInput] = useState('');
	const [messages, setMessages] = useState<DisplayMessage[]>([]);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState('');
	const [recipients, setRecipients] = useState<IMessageListItem[]>([]);
	const [request] = useState(() => new RequestScope());
	const list = useRef<HTMLDivElement>(null);
	const active = useRef<AbortController>();
	const live = useRef(true);
	const chain = useRef(0);
	const history = useRef<IMessageItem[]>([]);
	const scope = chat ? `${chat.type}:${chat.room}` : 'standalone';
	const completion = useRef(onComplete);
	completion.current = onComplete;
	useLayoutEffect(() => {
		chain.current++;
		reference.current = undefined;
		previousReview.current = undefined;
		history.current = [];
		previousRoom.current = undefined;
	}, [scope]);
	useEffect(() => {
		live.current = true;
		request.resume();
		return () => {
			live.current = false;
			active.current?.abort();
			request.dispose();
		};
	}, [request]);
	const loadRecipients = async () => {
		try {
			const response = await request.get<IMessageListItem[]>('/message/chat_list');
			if (live.current)
				setRecipients(
					response.data.data.filter(item => !!item.room && !item.room.startsWith('ai_'))
				);
		} catch {
			if (live.current) setNotice('无法加载收件人，请点击刷新收件人重试');
		}
	};
	useEffect(() => {
		if (expanded && list.current) list.current.scrollTop = list.current.scrollHeight;
	}, [messages, expanded]);
	const copy = async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setNotice('已复制');
		} catch {
			setNotice('复制失败，请选中文字后复制');
		}
	};
	const send = async (text = input) => {
		text = text.trim();
		if (!text || active.current || text.length > 8000) return;
		// Confirmation commands never go to the model or resolve targets by name.
		if (['确认发送', '确认保存', '确认修改', '确认删除', '取消'].includes(text)) {
			if (messages.at(-1)?.generation === chain.current && proposal.current?.respond(text)) {
				setInput('');
				setNotice('');
			} else {
				setNotice('请核对对应的操作预览');
			}
			return;
		}
		const controller = new AbortController();
		active.current = controller;
		const requestChain = chain.current;
		const previous = previousReview.current;
		const plan = planReview(text, previous);
		previousReview.current = undefined;
		const intent = recipientIntent(text, reference.current);
		const lastReference = reference.current;
		reference.current = undefined;
		const related =
			!intent &&
			!plan &&
			!needsDiscovery(text) &&
			needsConversation(text, !!chat && previousRoom.current === chat.room);
		if (related && !chat) {
			active.current = undefined;
			setNotice('请先打开要讨论的聊天');
			return;
		}
		const context = related && chat ? { ...chat } : null;
		const turns = previousRoom.current === context?.room ? history.current : [];
		const target = context
			? context.name + (context.type === 'private' ? ' · 私聊 ' : ' · 群聊 ') + context.receiverId
			: undefined;
		const source = intent?.name || plan?.label || context?.name || '独立对话';
		const userId = crypto.randomUUID(),
			replyId = crypto.randomUUID();
		setBusy(true);
		setNotice('');
		setMessages(previous => [
			...previous,
			{ id: userId, role: 'user', text, source },
			{ id: replyId, role: 'assistant', text: '', source, status: 'generating' }
		]);
		const item = (content: string, senderId: number): IMessageItem => ({
			sender_id: senderId,
			receiver_id: user.id,
			room: context?.room || `desktop_${user.id}`,
			content,
			avatar: '',
			type: 'text',
			file_size: null,
			created_at: new Date()
		});
		try {
			const result = await generateReply(text, turns, {
				reference: lastReference,
				review: plan ? { plan, current: chat || undefined, previous } : undefined,
				room: context?.room,
				currentChatType: context?.type || 'assistant',
				currentReceiverId: context?.receiverId,
				memoryEnabled: false,
				throwOnError: true,
				signal: controller.signal,
				onEvent: event => {
					if (!live.current || controller.signal.aborted) return;
					setMessages(previous =>
						previous.map(message =>
							message.id === replyId
								? { ...message, activity: updateActivity(message.activity || [], event) }
								: message
						)
					);
				},
				onDelta: value => {
					if (!live.current || controller.signal.aborted) return;
					setMessages(previous =>
						previous.map(message =>
							message.id === replyId ? { ...message, text: value } : message
						)
					);
				}
			});
			if (!live.current || controller.signal.aborted) return;
			const destination = result.resolvedTarget || context;
			const actions =
				result.actions?.filter(
					action =>
						action.confirmationId &&
						action.requiresConfirmation &&
						((action.type === 'change_task' && !!action.payload.before) ||
							(action.type === 'create_tasks' &&
								Array.isArray(action.payload.todos) &&
								action.payload.todos.length > 0) ||
							(action.type === 'send_message' &&
								!!destination &&
								action.payload.room === destination.room &&
								action.payload.chatType === destination.type &&
								!!action.payload.content))
				) || [];
			const draft = actions.some(action => action.type === 'send_message')
				? undefined
				: result.draftMessage;
			setMessages(previous =>
				previous.map(message =>
					message.id === replyId
						? {
								...message,
								text: result.text,
								status: 'completed',
								suggestions: result.replySuggestions,
								draft,
								actions,
								target: result.resolvedTarget
									? result.resolvedTarget.name +
										' · ' +
										(result.resolvedTarget.type === 'group' ? '群聊 ' : '私聊 ') +
										result.resolvedTarget.receiverId
									: target,
								generation: requestChain
							}
						: message
				)
			);
			if (draft) void loadRecipients();
			if (requestChain === chain.current) {
				previousRoom.current = context?.room;
				previousReview.current = result.selection;
				reference.current = result.selected || {
					receiverId: destination?.receiverId,
					type: destination?.type,
					suggestions: result.replySuggestions,
					draft: result.draftMessage,
					room:
						destination?.room ||
						(result.selection?.rooms.length === 1 ? result.selection.rooms[0].room : undefined)
				};
				history.current =
					plan || intent ? [] : [...turns, item(text, user.id), item(result.text, 0)].slice(-20);
			}
			setInput(previous => (previous.trim() === text ? '' : previous));
			completion.current?.();
		} catch (error) {
			if (!live.current) return;
			const stopped = controller.signal.aborted;
			setMessages(previous =>
				previous.map(message =>
					message.id === replyId
						? {
								...message,
								status: stopped ? 'stopped' : 'error',
								text: stopped
									? message.text || '已停止生成'
									: `${message.text ? `${message.text}\n\n` : ''}${error instanceof Error ? error.message : '连接失败，请重试。'}`
							}
						: message
				)
			);
		} finally {
			if (active.current === controller) active.current = undefined;
			if (live.current) setBusy(false);
		}
	};
	useEffect(() => {
		if (expanded) field.current?.focus();
	}, [expanded]);
	const recipient = recipientIntent(input, reference.current);
	const preview = planReview(input, previousReview.current);
	const usingChat =
		chat &&
		!needsDiscovery(input) &&
		needsConversation(input.trim(), previousRoom.current === chat.room);
	return (
		<div className="assistant-content">
			<div className="assistant-context">
				<span>{chat ? '当前：' + chat.name : '独立对话'}</span>
				{recipient ? (
					<small>核对收件人</small>
				) : preview ? (
					<small>{preview.label}</small>
				) : (
					chat && <small>{usingChat ? '本次使用聊天记录' : '按需引用'}</small>
				)}
			</div>
			<div
				className={`assistant-messages ${!messages.length ? 'is-empty' : ''}`}
				ref={list}
				aria-live="polite"
				aria-relevant="additions"
			>
				{!messages.length && (
					<div className="assistant-welcome">
						<img src="/ai-assistant.svg" alt="" />
						<h2>有什么可以帮你？</h2>
						<p>
							{chat
								? '试试“总结最近的聊天”，或说“只看当前聊天”。'
								: '试试“今天有哪些重要消息”或“总结最近的聊天”。'}
						</p>
					</div>
				)}
				{messages.map(message => (
					<article key={message.id} className={`assistant-message ${message.role}`}>
						<div className="message-source">
							{message.role === 'assistant' ? '柚子助手' : '你'} · {message.source}
						</div>
						<div className="message-text">
							{message.text}
							{message.status === 'generating' && (
								<AssistantActivity active={message.activity || []} hasText={!!message.text} />
							)}
						</div>
						{message.status === 'stopped' && message.text !== '已停止生成' && (
							<small>已停止生成</small>
						)}
						{message.status === 'completed' && (
							<button className="copy-button" onClick={() => void copy(message.text)}>
								复制回答
							</button>
						)}
						{message.actions?.map(action => {
							const latest =
								message === messages.at(-1) &&
								message.actions?.length === 1 &&
								message.generation === chain.current;
							return (
								<Proposal
									ref={latest ? proposal : undefined}
									latest={latest}
									key={action.confirmationId}
									action={action}
									target={message.target || message.source}
								/>
							);
						})}
						{message.status === 'completed' && message.draft && (
							<div className="assistant-draft">
								<MessageDraft draft={message.draft} conversations={recipients} />
								<button className="copy-button" onClick={() => void loadRecipients()}>
									刷新收件人
								</button>
							</div>
						)}
						{message.suggestions?.map((suggestion, index) => (
							<button
								className="reply-suggestion"
								key={index}
								onClick={() => (onInsert ? onInsert(suggestion) : void copy(suggestion))}
							>
								{suggestion}
								<span>{onInsert ? '填入草稿' : '复制'}</span>
							</button>
						))}
					</article>
				))}
			</div>
			{chat && (
				<div className="assistant-shortcuts">
					{[
						['总结聊天', '请总结当前聊天的重点。'],
						['回复建议', '根据当前聊天，给我几个合适的回复建议，仅提供建议。'],
						['提取待办', '整理当前聊天里的待办，列出负责人和截止时间。']
					].map(([label, prompt]) => (
						<button key={label} disabled={busy} onClick={() => void send(prompt)}>
							{label}
						</button>
					))}
				</div>
			)}
			<form
				className="assistant-composer"
				onSubmit={event => {
					event.preventDefault();
					void send();
				}}
			>
				<textarea
					ref={field}
					aria-label="向 AI 助手提问"
					placeholder={chat ? '例如，帮我回复对方…' : '问点什么…'}
					value={input}
					maxLength={8000}
					onChange={event => {
						setInput(event.target.value);
						setNotice('');
					}}
					onKeyDown={event => {
						if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
							event.preventDefault();
							void send();
						}
					}}
				/>
				<div>
					<span role="status">{notice || (busy ? '正在生成…' : 'Enter 提问 · Shift 换行')}</span>
					{busy ? (
						<button
							key="stop"
							type="button"
							onClick={event => {
								event.preventDefault();
								active.current?.abort();
							}}
						>
							停止
						</button>
					) : (
						<button key="send" type="submit" aria-label="发送提问" disabled={!input.trim()}>
							提问
						</button>
					)}
				</div>
			</form>
		</div>
	);
}

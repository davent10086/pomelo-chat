import type { IMessageListItem } from '@/components/ChatTool/type';
import type { AgentAction } from '@/hooks/useAiAssistant';
import request from '@/utils/request';

export type Recipient = {
	room: string;
	name: string;
	type: 'private' | 'group';
	receiverId: number;
};
export type Reference = {
	suggestions?: string[];
	room?: string;
	draft?: string;
	receiverId?: number;
	type?: Recipient['type'];
};

export function selectSuggestion(text: string, ref?: Reference) {
	const match = text
		.trim()
		.match(
			/^(?:就用|选|选择|用)(?:刚才的?|上面的?)?第([一二三四五1-5])(?:条|个|种)(?:建议|回复|方案)?[。！!]?$/u
		);
	if (!match) return;
	const index = Number(match[1]) || '零一二三四五'.indexOf(match[1]);
	const draft = ref?.suggestions?.[index - 1];
	if (!draft) return { text: '上一轮没有对应的回复，请重新指定内容。' };
	return { text: '已选中第' + index + '条，尚未发送。\n' + draft, selected: { ...ref, draft } };
}

export function recipientIntent(input: string, reference?: Reference) {
	const text = input.trim();
	if (/不要|无需|不用|别发|独立提问/.test(text)) return;
	if (
		reference?.draft &&
		reference.room &&
		/^(再短|简短一点|换个说法|改成|语气|再委婉|再正式|更正式|再客气)/.test(text)
	)
		return { name: '对方', edit: true };
	const ordinal = text.match(
		/^(?:请|帮我|请帮我)?(?:把|将|就用|用)?(?:刚才的?|上面的?)?第([一二三四五1-5])(?:条|个|种)(?:建议|回复|方案)?(?:发给|发送给|回复给|回给)([^，。！!？?]{1,36})[。！!]?$/
	);
	if (ordinal)
		return {
			name: ordinal[2].trim(),
			index:
				'一二三四五'.indexOf(ordinal[1]) >= 0
					? '一二三四五'.indexOf(ordinal[1])
					: Number(ordinal[1]) - 1
		};
	if (reference?.room && /^(?:请|帮我)?回复(?:他|她|对方)[，,：: ]/.test(text))
		return { name: text.match(/回复(他|她|对方)/)![1] };
	const named =
		text.match(
			/^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?(?:发给|发送给|回复给|回复|告诉)([^，,：:。\s！?？]{1,32})[，,：:\s](.+)$/s
		) ||
		text.match(
			/^(?:请)?(?:帮我|替我)?给([^，,：:。\s]{1,32}?)(?:发消息|发一条消息|发个消息|回消息|回复)[，,：:\s]*(.+)$/s
		);
	if (named && !/^(他|她|对方|一下|一下对方|这个群|当前会话)$/.test(named[1]))
		return { name: named[1] };
	const forward = text.match(
		/^(?:把|将)?(?:刚才的?|上面的?)?(?:草稿|这条|这段话|那个|那条|选中的那条|选中的回复)?(?:发给|发送给)([^，。！!？?]{1,36})[。！!]?$/
	);
	if (forward) return { name: forward[1].trim(), useDraft: true };
}

export async function resolveRecipient(
	intent: NonNullable<ReturnType<typeof recipientIntent>>,
	reference?: Reference,
	signal?: AbortSignal
) {
	const implicit = /^(他|她|对方|当前聊天|这个群)$/.test(intent.name);
	if (implicit && !reference?.room) return '请告诉我收件人的名字或群名。';
	const { data } = await request.get<IMessageListItem[]>('/message/chat_list', { signal });
	if (data.code !== 200 || !Array.isArray(data.data)) throw new Error('暂时无法核对收件人');
	const key = intent.name.replace(/^@/, '').toLowerCase();
	const matches = data.data.filter(
		item =>
			item.room &&
			!item.room.startsWith('ai_') &&
			(implicit
				? item.room === reference?.room
				: [item.name, item.receiver_username].some(value => value?.toLowerCase() === key))
	);
	if (
		implicit &&
		matches.length === 1 &&
		!matches[0].receiver_username &&
		/^(他|她)$/.test(intent.name)
	)
		return '请告诉我具体收件人，或明确说发给这个群。';
	if (matches.length !== 1)
		return matches.length
			? '有多个同名会话，请用完整用户名指定收件人。'
			: '没有找到收件人，请核对用户名或群名。';
	const item = matches[0];
	if (
		implicit &&
		((reference?.receiverId !== undefined && reference.receiverId !== item.receiver_id) ||
			(reference?.type && reference.type !== (item.receiver_username ? 'private' : 'group')))
	)
		return '收件人发生变化，请重新指定。';
	const target: Recipient = {
		room: item.room,
		name: item.name || item.receiver_username || item.room,
		type: item.receiver_username ? 'private' : 'group',
		receiverId: item.receiver_id
	};
	if (intent.index === undefined && !intent.useDraft) return { target };
	const content =
		intent.index === undefined ? reference?.draft : reference?.suggestions?.[intent.index];
	if (!content) return '上一轮没有对应的回复，请指定要发送的内容。';
	const prepared = await request.post<unknown, { action: AgentAction }>(
		'/assistant/actions/message-draft',
		{ room: target.room, chatType: target.type, content },
		{ signal }
	);
	const action = prepared.data.data?.action;
	if (
		prepared.data.code !== 200 ||
		action?.type !== 'send_message' ||
		action.payload.room !== target.room ||
		action.payload.chatType !== target.type ||
		action.payload.content !== content.trim() ||
		Number(action.payload.receiverId) !== target.receiverId
	)
		throw new Error('收件人或正文发生变化，请重新核对。');
	return { target, action };
}

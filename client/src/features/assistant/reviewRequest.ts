import request from '@/utils/request';
import type { IMessageListItem } from '@/components/ChatTool/type';
import type { ReviewResult } from '@/components/ConversationReview/types';
import { selectRooms, type Plan, type Selection } from './reviewScope';

function describe(result: ReviewResult, selection: Selection) {
	const { coverage } = result;
	const names = new Map(selection.rooms.map(item => [item.room, item.name]));
	const lines = [
		coverage.since + (coverage.until === coverage.since ? '' : ' 至 ' + coverage.until),
		(selection.limited ? '仅查最近活跃的 5 个会话' : '已查 ' + names.size + ' 个会话') +
			' · ' +
			[...names.values()].join('、'),
		'分析了 ' +
			coverage.analyzedMessages +
			' 条文字消息' +
			(coverage.skippedMedia ? '，跳过 ' + coverage.skippedMedia + ' 条非文字消息' : '')
	];
	if (
		coverage.hasEarlier ||
		coverage.contentTruncated ||
		coverage.rooms?.some(room => room.partial)
	)
		lines.push('已达到读取上限，结果仅覆盖部分内容。');
	if (!coverage.analyzedMessages) lines.push('这个时间段内没有可分析的文字消息。');
	const seen = new Set<string>();
	for (const [key, label] of [
		['answer', '回答'],
		['decisions', '决定'],
		['actions', '行动事项'],
		['questions', '待确认'],
		['topics', '讨论重点']
	] as const) {
		const entries = [];
		for (const item of result[key]) {
			if (seen.has(item.text)) continue;
			seen.add(item.text);
			const sources = [
				...new Set(
					item.sources.map(source => names.get(source.room || result.room)).filter(Boolean)
				)
			];
			entries.push('• ' + item.text + (sources.length ? ' 〔' + sources.join('、') + '〕' : ''));
		}
		if (entries.length) lines.push('\n' + label, ...entries);
	}
	if (!seen.size && coverage.analyzedMessages) lines.push('没有找到有消息依据的结论。');
	return lines.join('\n');
}

export async function reviewRequest(
	text: string,
	plan: Plan,
	signal?: AbortSignal,
	current?: Selection['rooms'][number],
	previous?: Selection
): Promise<{ text: string; selection?: Selection }> {
	if (text.length > 1500) return { text: '请把回顾问题缩短到 1500 字以内。' };
	let list: IMessageListItem[] = [];
	if (['named', 'all', 'private', 'group'].includes(plan.kind)) {
		const { data } = await request.get<IMessageListItem[]>('/message/chat_list', { signal });
		if (data.code !== 200 || !Array.isArray(data.data)) throw new Error('暂时无法获取会话列表。');
		list = data.data;
	}
	signal?.throwIfAborted();
	const selection = selectRooms(plan, list, current, previous);
	if (typeof selection === 'string') return { text: selection };
	const [first, ...rest] = selection.rooms;
	const question =
		plan.kind === 'repeat' && previous?.question
			? (
					'沿用原问题的主题，时间以本次范围为准。原问题：' +
					previous.question.slice(0, 500) +
					'\n追问：' +
					text
				).slice(0, 1500)
			: text;
	const { data } = await request.post<unknown, ReviewResult>(
		'/assistant/agent/review',
		{
			room: first.room,
			extraRooms: rest.map(({ room }) => ({ room })),
			range: selection.range,
			question
		},
		{ signal, timeout: 125000 }
	);
	signal?.throwIfAborted();
	if (data.code !== 200 || !data.data)
		throw new Error('无法回顾这些会话，请检查访问权限或稍后重试。');
	return {
		text: describe(data.data, selection),
		selection: {
			...selection,
			question: selection.question || text,
			range: {
				preset: 'custom',
				since: data.data.coverage.since,
				until: data.data.coverage.until
			}
		}
	};
}

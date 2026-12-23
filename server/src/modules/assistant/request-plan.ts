import type { AgentPlan } from './agent-orchestrator';
import { executePomeloTool, type PomeloToolContext } from './tools/pomelo-tools';

// Preserve the latest turns verbatim and retain earlier lines relevant to the question.
export function compactHistory(text: string, question: string, limit = 6000) {
	if (text.length <= limit) return text;
	const keep = Math.floor(limit * 0.65);
	const terms = new Set(
		question
			.toLowerCase()
			.match(/[a-z0-9_-]{3,}|[\u4e00-\u9fff]{2}/g)
			?.slice(0, 40)
	);
	const tail = text.slice(-keep);
	const earlier = text
		.slice(0, -keep)
		.split('\n')
		.map((line, i) => {
			const lower = line.toLowerCase();
			return { line, i, score: [...terms].filter(t => lower.includes(t)).length };
		})
		.filter(row => row.line.trim())
		.sort((a, b) => b.score - a.score || b.i - a.i);
	const selected = [];
	let left = limit - keep - 40;
	for (const row of earlier) {
		if (left < 30) break;
		const n = Math.min(500, left - 1);
		const line = row.line.length > n ? row.line.slice(0, n - 1) + '…' : row.line;
		selected.push({ ...row, line });
		left -= line.length + 1;
	}
	return (
		'[早期对话节选]\n' +
		selected
			.sort((a, b) => a.i - b.i)
			.map(r => r.line)
			.join('\n') +
		'\n[最近对话]\n' +
		tail
	);
}

export function discoveryType(input: string) {
	const match = input
		.trim()
		.match(
			/^(?:请|麻烦)?(?:你)?(?:帮我|为我)?(?:查找|查询|查|看|搜索|搜|总结|汇总|回顾|整理)?(?:一下|下)?(?:我)?(?:最近的?|近期的?)?(?:所有|全部|各个|多个)(私聊|群聊|会话|聊天)(?:[，,。？?：:\s]|中|里|的|$)/
		);
	if (
		!match ||
		/排除|除了|只看|仅限|不含|不要|指定|未读|@|文件|附件|图片|消息类型|昨天|今天|上周|本周|个月|\d+天/.test(
			input
		)
	)
		return;
	return match[1] === '私聊' ? 'private' : match[1] === '群聊' ? 'group' : 'all';
}

export function excludedByIntent(input: string) {
	const excluded: string[] = [];
	if (!/群|成员|公告|群主|资料|联系人|名片|group|member|contact/i.test(input))
		excluded.push('get_conversation_info');
	if (
		!/待办|事项|任务|完成|安排|处理|提醒|截止|遗漏|漏掉|忘记|还有什么事|改到|推迟|延期|重开|todo|task|remind/i.test(
			input
		)
	)
		excluded.push('search_tasks');
	if (!/文件|附件|图片|截图|文档|合同|PDF|OCR|file|attachment|image/i.test(input))
		excluded.push('read_attachment');
	return excluded;
}

export async function preloadBatch(type: string, ctx: PomeloToolContext, plan: AgentPlan) {
	const run = async (tool: string, args: Record<string, unknown>) => {
		try {
			const data = await executePomeloTool(ctx, { name: tool, args });
			plan.preToolTrace.push({ tool, status: 'success' });
			return data;
		} catch {
			ctx.signal?.throwIfAborted();
			plan.preToolTrace.push({ tool, status: 'error' });
			return;
		}
	};
	const directory = await run('find_conversations', { type, limit: 5 });
	if (!directory || !Array.isArray(directory.conversations)) return;
	const rooms = directory.conversations.map(c => c.room as string);
	const page = rooms.length
		? await run('search_messages', { rooms, limit: 50 })
		: { matches: [], hasMore: false };
	if (!page || !Array.isArray(page.matches)) return;
	const shortened = compactMessages(page.matches, '', 12000);
	const complete =
		!shortened &&
		!directory.hasMore &&
		!page.hasMore &&
		page.matches.every(m => m.type === 'text' && m.content.length < 500);
	plan.observations.batch = {
		conversations: directory.conversations,
		moreRooms: directory.hasMore,
		messages: page.matches,
		shortened,
		moreMessages: page.hasMore,
		complete
	};
	return complete;
}

export function compactMessages(rows: Array<{ content: string }>, question: string, limit = 10000) {
	const total = rows.reduce((size, row) => size + row.content.length, 0);
	if (total <= limit) return false;
	let left = limit;
	const sorted = [...rows].sort((a, b) => a.content.length - b.content.length);
	for (const [i, row] of sorted.entries()) {
		const share = Math.floor(left / (sorted.length - i));
		row.content = compactHistory(row.content, question, share);
		left -= row.content.length;
	}
	return true;
}

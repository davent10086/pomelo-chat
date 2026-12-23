import type { IMessageListItem } from '@/components/ChatTool/type';
import type { ReviewRange } from '@/components/ConversationReview/types';

type Room = Pick<IMessageListItem, 'room' | 'name'>;
type Candidate = Pick<IMessageListItem, 'room' | 'name' | 'receiver_username' | 'updated_at'>;
export type Selection = { rooms: Room[]; range: ReviewRange; limited: boolean; question?: string };
export type Plan = {
	label: string;
	range: ReviewRange;
	kind: 'all' | 'group' | 'private' | 'named' | 'current' | 'repeat' | 'clarify';
	names?: string[];
};

const calendar = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Asia/Shanghai',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit'
});

function dates(text: string, now: Date): ReviewRange | undefined {
	if (/今天|今日/.test(text)) return { preset: 'today' };

	const today = calendar.format(now);
	const ago = (n: number) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
	const days = text.match(/(?:最近|过去|近)(\d{1,3}|一|两|二|三|七)天/);
	if (days) {
		const count = Number(days[1]) || '零一二三四五六七'.indexOf(days[1].replace('两', '二'));
		if (count < 1 || count > 31) return;
		return { preset: 'custom', since: ago(count - 1), until: today };
	}
	if (/昨天|昨日/.test(text)) return { preset: 'custom', since: ago(1), until: ago(1) };
	if (/本周|这周|上周/.test(text)) {
		const weekday = (new Date(today).getUTCDay() + 6) % 7;
		const last = text.includes('上周');
		return {
			preset: 'custom',
			since: ago(weekday + (last ? 7 : 0)),
			until: last ? ago(weekday + 1) : today
		};
	}
	if (/个月|本月|上月|年前|小时|天前|前天|(?:近|过去)[四五六八九十]+天/.test(text)) return;
	return { preset: 'week' };
}

const toolRequest =
	/文件|图片|PDF|附件|未读|@我|待办列表|已保存的待办|完成待办|修改待办|删除待办|改到|发给|发送给|需要处理|要处理|还没处理|没回复|未回复|还有谁|群成员|群公告|群主/i;
export function needsDiscovery(text: string) {
	return toolRequest.test(text) && !/当前|这里|这个群|这段聊天|本群|这条|对方/.test(text);
}

// Only route read requests. A named or restricted query must never fall back to a broader search.
export function planReview(
	input: string,
	previous?: Selection,
	now = new Date()
): Plan | undefined {
	const text = input.slice(0, 1501).trim().replace(/\s+/g, '');
	if (
		!text ||
		/不要|不用|无需|别看|别查|不查|不读取|独立提问|独立对话|不引用|不关联|不需要|禁止/.test(text)
	)
		return;
	// Mixed requests need the main agent's directory, file and task tools.
	if (toolRequest.test(text)) return;
	const period = /今天|今日|昨天|昨日|本周|这周|上周|最近|近期|过去|近.{1,3}天/;
	const explicit = /当前|这段|这个群|这个会话|本群|本次会话|这里|这条/;
	const range = dates(text, now);
	const clarify: Plan = { kind: 'clarify', label: '需要明确范围', range: { preset: 'week' } };
	if (
		/^(?:请)?(?:只看|只查|仅看|仅查)(?:当前|这段|这个|本)(?:聊天|对话|会话|群聊|群)[。！!]?$/.test(
			text
		)
	)
		return { kind: 'current', label: '当前聊天', range: previous?.range || { preset: 'week' } };
	if (
		previous &&
		/^(那|还有|再|只看|其中|这些|哪些|有没有|谁负责|具体|继续)/.test(text) &&
		!/当前|和.+聊天|群|私聊|所有|全部|发送|保存|回复|写|讲|故事/.test(text) &&
		/^(?:那)?(?:昨天|今天|上周|这周)呢|待办|重点|决定|负责|截止|未回复|重要|进展|遗漏|还有呢/.test(
			text
		)
	)
		return range
			? { kind: 'repeat', label: '沿用上次会话', range: period.test(text) ? range : previous.range }
			: clarify;
	if (
		!/总结|回顾|整理|梳理|概括|汇总|看看|查找|搜一下|查一下|提取|什么|哪些|有没有|谁|进展|说了|聊了|忘记|漏掉|重要消息|未回复/.test(
			text
		)
	)
		return;
	if (/发给|发送给|帮我回|帮我发|写一|翻译|润色|怎么用|如何|示例/.test(text)) return;
	if (explicit.test(text)) {
		if (!period.test(text) || !/聊天|会话|消息|群|这里|对话/.test(text)) return;
		return range ? { kind: 'current', label: '当前聊天', range } : clarify;
	}
	const clean = text
		.replace(
			/^(?:请|麻烦)?(?:你)?(?:帮我|为我)?(?:总结|回顾|整理|梳理|概括|汇总|看看|查找|搜|查|提取|只看|只查)?(?:一下|下)?/,
			''
		)
		.replace(
			/(?:最近|过去|近)?(?:\d+|[一两二三七])天|今天|今日|昨天|昨日|本周|上周|这周|最近|近期|过去一周|近一周/g,
			''
		)
		.replace(/^的/, '');
	const person = clean.match(
		/^(?:我)?(?:和|跟|与)(.{1,64}?)(?:之间)?的?(?:聊天|对话|会话|消息|私聊|聊了|说了)/
	);
	const group = clean.match(
		/^([^，。？！]{1,40}?群)(?:里|的|聊了|有什么|进展|消息|讨论|说了|[？?。]|$)/
	);
	const named = clean.match(/^(.{1,40}?)(?:里的|的)(?:聊天|对话|消息|会话|进展|讨论)/);
	const generic =
		/^(?:我(?:的)?)?(?:有(?:什么|哪些|没有)|哪些|什么)?(?:重要|未回复|所有|全部|活跃)(?:的)?(?:消息|聊天|会话)/.test(
			clean
		);
	const target = person?.[1] || group?.[1] || (generic ? undefined : named?.[1]);
	if (
		target &&
		!/^(?:我|我的|全部|所有|各|各个|每个|多个|活跃|群|私聊|群聊|所有群|全部群|各群|所有群聊|所有私聊|重要)$/.test(
			target
		)
	) {
		const names = target.split(/、|以及/).filter(Boolean);
		if (!range || !names.length || names.length > 5 || /除|只看|不含|不要/.test(target))
			return clarify;
		return { kind: 'named', label: names.join('、'), names, range };
	}
	const broad = /所有|全部|各个|各群|跨会话|多个会话|每个群/.test(text);
	if (!broad && !period.test(text) && !/忘记做|漏掉的待办/.test(text)) return;
	if (!/聊天|会话|消息|对话|群聊|私聊|谁.{0,3}找过?我|忘记做|漏掉的待办|未回复|各群/.test(text))
		return;
	if (!range || /除了|排除|不含|仅限|指定|和.+聊|跟.+聊/.test(text)) return clarify;
	if (
		!/^(?:我的?|所有|全部|各个|各|多个|每个|跨|活跃|重要|有|哪些|什么|谁|有没有|还有|未回复|的){0,6}(?:聊天|会话|消息|对话|群|私聊|找我|找过我|忘记做|漏掉|未回复)/.test(
			clean
		) &&
		!/谁.{0,3}找过?我|忘记做|未回复/.test(clean)
	)
		return clarify;
	const groups = /群/.test(clean),
		direct = /私聊/.test(clean);
	if (groups && !direct) return { kind: 'group', label: '最近群聊', range };
	if (direct && !groups) return { kind: 'private', label: '最近私聊', range };
	return { kind: 'all', label: '最近会话', range };
}

export function selectRooms(
	plan: Plan,
	list: Candidate[],
	current?: Room,
	previous?: Selection
): Selection | string {
	const { range } = plan;
	if (plan.kind === 'clarify')
		return '请明确要查的会话或时间，例如“总结昨天和小王的聊天”或“最近三天有哪些重要消息”。';
	if (plan.kind === 'repeat') return previous ? { ...previous, range } : '请重新说明要查看的会话。';
	if (plan.kind === 'current')
		return current
			? { rooms: [current], range, limited: false }
			: '请打开要查看的聊天，或直接告诉我会话名称。';
	const seen = new Set<string>();
	const candidates = list
		.filter(item => {
			if (!item.room || item.room.startsWith('ai_') || seen.has(item.room)) return false;
			seen.add(item.room);
			return true;
		})
		.sort((a, b) => +new Date(b.updated_at) - +new Date(a.updated_at));
	const selected: Candidate[] = [];
	if (plan.kind === 'named') {
		for (const name of plan.names || []) {
			const key = name.replace(/^@/, '').toLowerCase();
			const matches = candidates.filter(item =>
				[item.name, item.receiver_username].some(value => value?.toLowerCase() === key)
			);
			if (!matches.length) return '没有找到“' + name + '”，请用完整的会话名或用户名重新提问。';
			if (matches.length > 1)
				return '有多个会话叫“' + name + '”，请用用户名重新提问，或打开目标聊天后说“总结当前聊天”。';
			if (!selected.includes(matches[0])) selected.push(matches[0]);
		}
	} else {
		selected.push(
			...candidates.filter(
				item => plan.kind === 'all' || !!item.receiver_username === (plan.kind === 'private')
			)
		);
	}
	if (!selected.length) return '没有找到符合范围的会话。';
	return {
		rooms: selected.slice(0, 5).map(({ room, name }) => ({ room, name })),
		range,
		limited: selected.length > 5
	};
}

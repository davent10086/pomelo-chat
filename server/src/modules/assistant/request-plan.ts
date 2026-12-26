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
	const seen = new Set<string>();
	const selected = [];
	let left = limit - keep - 40;
	for (const row of earlier) {
		if (left < 30) break;
		if (seen.has(row.line)) continue;
		seen.add(row.line);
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

// Keep the previous answer's numbering and topic available for references like "the second one".
export function previousTurns(history: string, input: string) {
	const lines = history.trimEnd().split('\n');
	const last = lines.at(-1)?.replace(/^\d+:\s*/, '');
	if (last === input.trim()) lines.pop();
	return lines.slice(-12).join('\n').slice(-2200);
}

export function rankMemories(rows: unknown[], input: string, previous: string) {
	const tokens = (text: string) =>
		new Set(
			Array.from(
				text.toLowerCase().matchAll(/[a-z0-9_-]{3,}|(?=([\u4e00-\u9fff]{2}))/g),
				m => m[1] || m[0]
			).slice(-100)
		);
	const current = tokens(input);
	const earlier = tokens(previous);
	const scored = rows.map(row => {
		const words = tokens(String((row as { content?: string })?.content || ''));
		let score = 0;
		for (const word of words) score += current.has(word) ? 4 : earlier.has(word) ? 1 : 0;
		return { row, score };
	});
	return scored
		.filter(item => item.score > 0)
		.sort((a, b) => b.score - a.score)
		.slice(0, 5)
		.map(item => item.row);
}

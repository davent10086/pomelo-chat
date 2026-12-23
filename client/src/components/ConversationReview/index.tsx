import { Alert, Button, Drawer, Empty, Spin, Select, Segmented } from 'antd';
import { useEffect, useRef, useState } from 'react';
import request from '@/utils/request';
import type { ReviewItem, ReviewRange, ReviewResult } from './types';
import styles from './style.module.less';

import type { IMessageItem } from '@/components/MessageShow/type';
import { extractDocument } from './document';

interface Props {
	inline?: { active: boolean; close(): void };
	room: string;
	name: string;
	conversations: Array<{ room: string; name: string }>;
	messages: IMessageItem[];
	onLocate: (id: number, room: string) => void;
	onInsertText: (text: string) => void;
}
interface Batch {
	result: ReviewResult;
	answers: Array<{ question: string; items: ReviewItem[]; omittedItems: number }>;
}
const sections = [
	['topics', '讨论主题'], ['decisions', '已经决定'],
	['questions', '待确认问题'], ['actions', '行动事项']
] as const;
const timestamp = new Intl.DateTimeFormat('zh-CN', {
	timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
	hour: '2-digit', minute: '2-digit', hour12: false
});
const formatTime = (value: string) => timestamp.format(new Date(value));

export default function ConversationReview({ inline, room, name, conversations, messages, onLocate, onInsertText }: Props) {
	const [open, setOpen] = useState(false);
	const [range, setRange] = useState<ReviewRange>({ preset: 'today' });
	const [batches, setBatches] = useState<Batch[]>([]);
	const [active, setActive] = useState(0);
	const [question, setQuestion] = useState('');
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState('');
	const controllerRef = useRef<AbortController>();
	useEffect(() => () => controllerRef.current?.abort(), [room]);
	const [fileMode, setFileMode] = useState(false);
	const [extra, setExtra] = useState<string[]>([]);
	const [dragging, setDragging] = useState(false);
	const [forceOcr, setForceOcr] = useState(false);
	const [progress, setProgress] = useState('');
	const [file, setFile] = useState<File>();
	const [attachment, setAttachment] = useState<number>();
	const [document, setDocument] = useState<Awaited<ReturnType<typeof extractDocument>>>();
	const attachments = fileMode ? messages.filter(m => m.id && !m.recalled && (m.type === 'file' || m.type === 'image') && m.content.startsWith('/uploads/')) : [];
	const selected = attachments.find(m => m.id === attachment);
	const fileName = file?.name || selected?.file_name || selected?.fileName || selected?.content.split('/').pop();
	const roomName = (key: string) => conversations.find(c => c.room === key)?.name || key;
	const batch = batches[active];
	const cancel = () => {
		controllerRef.current?.abort();
		controllerRef.current = undefined;
		setLoading(false);
	};
	const close = () => { cancel(); setOpen(false); inline?.close(); };
	useEffect(() => {
		if (inline?.active === false) cancel();
	}, [inline?.active]);
	const changeRange = (next: ReviewRange) => {
		cancel(); setDocument(undefined); setRange(next); setBatches([]); setActive(0); setQuestion(''); setError('');
	};
	const chooseFile = (files: FileList | null) => {
		changeRange(range); setAttachment(undefined); setForceOcr(false); setDragging(false);
		setFile(files?.length === 1 ? files[0] : undefined);
		if (files && files.length > 1) setError('每次请选择一个文件');
	};
	const run = async (mode: 'new' | 'earlier' | 'ask', prompt?: string) => {
		if (loading) return;
		const previous = batch?.result;
		if (mode !== 'new' && !previous) return;
		const controller = new AbortController();
		controllerRef.current?.abort();
		controllerRef.current = controller;
		setLoading(true); setError(''); setProgress('正在读取内容…');
		const selectedRange: ReviewRange = previous && mode !== 'new'
			? { preset: 'custom', since: previous.coverage.since, until: previous.coverage.until } : range;
		try {
			let source = document;
			if (fileMode && (mode === 'new' || attachment !== undefined)) {
				if (!file && !selected) throw new Error('请选择可用文件');
				const extracted = await extractDocument(file || {
					name: fileName!, path: selected!.content
				}, controller.signal, message => { if (!controller.signal.aborted) setProgress(message); }, forceOcr, mode === 'ask' ? document : undefined);
				if (controller.signal.aborted) return;
				source = extracted;
			}
			setProgress('正在分析并核对来源…');
			const snapshots = mode === 'ask' ? previous?.coverage.rooms : undefined;
			const cursor = (key: string) => {
				const entry = snapshots?.find(item => item.room === key);
				return entry ? entry.newestId + 1 : undefined;
			};
			const response = await request.post<unknown, ReviewResult>('/assistant/agent/review', {
				room, range: fileMode ? { preset: 'today' } : selectedRange,
				document: fileMode && source ? { name: source.name, text: source.text } : undefined,
				extraRooms: fileMode || !extra.length ? undefined : extra.map(key => ({ room: key, beforeId: cursor(key) })),
				beforeId: fileMode ? undefined : snapshots ? cursor(room) : mode === 'earlier' ? previous?.coverage.nextBeforeId
					: mode === 'ask' && previous?.coverage.newestId ? previous.coverage.newestId + 1 : undefined,
				question: mode === 'ask' ? prompt : undefined
			}, { signal: controller.signal, timeout: 125000 });
			if (controllerRef.current !== controller || controller.signal.aborted) return;
			if (response.data.code !== 200 || !response.data.data)
				throw new Error(response.data.message || '回顾失败，请稍后重试');
			const result = response.data.data;
			if (fileMode) setDocument(source);
			if (mode === 'ask') {
				setBatches(items => items.map((item, index) => index === active ? {
					...item, answers: [...item.answers, { question: prompt || '', items: result.answer, omittedItems: result.omittedItems }]
				} : item));
				setQuestion('');
			} else if (mode === 'earlier') {
				setBatches(items => [...items, { result, answers: [] }]);
				setActive(batches.length);
			} else { setBatches([{ result, answers: [] }]); setActive(0); }
		} catch (caught) {
			if (controllerRef.current !== controller || controller.signal.aborted) return;
			const failure = caught as { message?: string };
			setError(failure.message || '回顾失败，请稍后重试');
		} finally {
			if (controllerRef.current === controller) { controllerRef.current = undefined; setLoading(false); }
		}
	};
	const locate = (id: number, key: string) => { close(); onLocate(id, key); };
	const renderItem = (item: ReviewItem, index: number, draft = false) => (
		<li className={styles.item} key={index}>
			<p>{item.text}</p>
			{(item.assignee || item.due) && <p className={styles.meta}>
				{item.assignee ? `负责人：${item.assignee}` : '负责人未明确'}
				{item.due ? ` · 截止：${item.due}` : ' · 截止时间未明确'}
			</p>}
			<div className={styles.sources}>
				{item.sources.map(source => document ? <details key={source.id}>
					<summary>{source.sender} · 查看原文</summary>
					<p>{document.text.slice((source.id - 1) * 1000, source.id * 1000)}</p>
				</details> : <button type="button" key={source.id}
					onClick={() => locate(source.id, source.room || room)} title={source.content}
					aria-label={`查看来源消息 ${source.id}：${source.sender}`}>
					{source.room && roomName(source.room) + " · "}{source.sender} · {formatTime(source.createdAt)}<span>{source.content}</span>
				</button>)}
			</div>
			{!fileMode && !extra.length && (draft ? <Button size="small" onClick={() => { onInsertText(item.text); close(); }}>填入输入框</Button>
				: <Button size="small" disabled={loading} onClick={() => void run('ask',
					`针对以下事项起草一条回复，不擅自承诺时间或事实，只返回可发给对方的正文：${item.text}`)}>起草回复</Button>)}
		</li>
	);
	const body = <>
			<Segmented options={['会话回顾', '文件问答']} value={fileMode ? '文件问答' : '会话回顾'}
				onChange={value => { changeRange(range); setFileMode(value === '文件问答'); setFile(undefined); setAttachment(undefined); }} />
			{fileMode ? <>
				<p className={styles.meta}>点击分析后，图片和需要识别的 PDF 页面、文件名及前 48,000 字会提交给同一个 AI 模型。文件不会发到聊天中。</p>
				<Select style={{ width: '100%' }} placeholder="选择聊天附件" value={attachment} allowClear
					notFoundContent="当前没有可选附件" onChange={value => { changeRange(range); setFile(undefined); setForceOcr(false); setAttachment(value); }}
					options={attachments.map(m => ({ value: m.id, label: m.file_name || m.fileName || m.content }))} />
				<label className={styles.drop} data-active={dragging}
					onDragOver={event => { event.preventDefault(); setDragging(true); }}
					onDragLeave={() => setDragging(false)}
					onDrop={event => { event.preventDefault(); chooseFile(event.dataTransfer.files); }}>
					<strong>{file?.name || '拖拽文件到这里，或点击选择'}</strong>
					<span>一次一个文件 · 最大 10 MB</span>
					<input type="file" aria-label="选择本地文件" accept=".pdf,.docx,.xlsx,.jpg,.jpeg,.png,.webp,.txt,.md,.csv,.tsv,.json,.log"
						onChange={e => { chooseFile(e.target.files); e.target.value = ''; }} />
				</label>
				<p className={styles.meta}>支持 PDF（最多 200 页，其中 OCR 最多 8 页）、DOCX、XLSX、JPG、PNG、WebP、TXT、Markdown、CSV、TSV、JSON 和日志。</p>
				{/\.pdf$/i.test(fileName || '') && <label><input type="checkbox" checked={forceOcr}
					onChange={e => { changeRange(range); setForceOcr(e.target.checked); }} /> 全部页面使用 OCR（适合文字层不完整的扫描件）</label>}
				{/\.xlsx$/i.test(fileName || '') && <p className={styles.meta}>读取可见工作表的单元格原始值，日期可能显示为序号。只读公式缓存值，不计算公式。</p>}
			</> : <>
			<p className={styles.meta}>根据服务端聊天记录整理，结论可核对原文。回顾和提问不会发送消息或保存任务。</p>
			<label className={styles.batch}>包含当前会话，可再选 4 个会话一起总结
				<Select mode="multiple" allowClear optionFilterProp="label" placeholder="添加会话" value={extra}
					onChange={keys => { changeRange(range); setExtra(keys); }}
					options={conversations.filter(c => c.room !== room).map(c => ({
						value: c.room, label: c.name, disabled: extra.length >= 4 && !extra.includes(c.room)
					}))} />
			</label>
			</>}
			<div className={styles.controls}>
				{!fileMode && <>
				<label>分析范围<select aria-label="回顾分析范围" value={range.preset}
					onChange={event => changeRange({ preset: event.target.value as ReviewRange['preset'] })}>
					<option value="today">今天</option><option value="week">最近七天</option><option value="custom">自定义日期</option>
				</select></label>
				{range.preset === 'custom' && <>
					<label>开始日期<input type="date" aria-label="回顾开始日期" value={range.since || ''}
						onChange={event => changeRange({ ...range, since: event.target.value })} /></label>
					<label>结束日期<input type="date" aria-label="回顾结束日期" value={range.until || ''}
						onChange={event => changeRange({ ...range, until: event.target.value })} /></label>
				</>}
				</>}
				<Button type="primary" loading={loading} disabled={fileMode ? !file && !attachment : range.preset === 'custom' &&
					(!range.since || !range.until || range.since > range.until)} onClick={() => void run('new')}>{fileMode ? '分析文件' : extra.length ? '跨会话总结' : '开始回顾'}</Button>
				{loading && <Button onClick={cancel}>停止生成</Button>}
			</div>
			{!fileMode && <p className={styles.meta}>日期按北京时间计算，自定义范围最多 31 天。{extra.length ? '每个会话最多取最新 50 条，共最多 200 条。' : '每段最多读取 200 条消息。'}</p>}
			{error && <Alert type="error" showIcon message={error} />}
			{loading && <div role="status" className={styles.progress}><Spin size="small" /> {progress}</div>}
			{batch && <>
				{batches.length > 1 && <label className={styles.batch}>已回顾的分段<select aria-label="回顾分段" value={active}
					disabled={loading} onChange={event => { setActive(Number(event.target.value)); setQuestion(''); }}>
					{batches.map((_, index) => <option key={index} value={index}>第 {index + 1} 段{index === 0 ? '（最新）' : '（更早）'}</option>)}
				</select></label>}
				<div className={styles.coverage} role="status">
					{document ? <><strong>{document.name}</strong><p>已分析 {document.text.length} 字，按每千字分段引用。</p>
						{document.scanned > 0 && <p>已使用 OCR 识别 {document.scanned} 页，请核对重要数字和原文。</p>}
						{document.truncated && <Alert type="warning" message="文件过长，仅分析前 48,000 字。" />}</> : <>
					<strong>本段实际覆盖范围</strong>
					<p>{batch.result.coverage.since} 至 {batch.result.coverage.until} · 已读取 {batch.result.coverage.scannedMessages} 条，分析 {batch.result.coverage.analyzedMessages} 条文字消息。</p>
					{batch.result.coverage.oldestMessageAt && <p>{formatTime(batch.result.coverage.oldestMessageAt)} — {formatTime(batch.result.coverage.newestMessageAt!)}</p>}
					{batch.result.coverage.rooms?.map(item => <p key={item.room}>{roomName(item.room)} · {item.analyzed} 条文字{item.partial && '（仅覆盖部分内容）'}</p>)}
					<p>快照生成于 {formatTime(batch.result.coverage.capturedAt)}，新消息需重新回顾。</p>
					{batch.result.coverage.skippedMedia > 0 && <p>跳过 {batch.result.coverage.skippedMedia} 条非文字消息，未解析附件内容。</p>}</>}
				</div>
				{batch.result.coverage.hasEarlier && <Alert type="warning" showIcon message="仅分析了部分消息，所选日期内还有更早内容。结论仅适用于本段。" />}
				{batch.result.coverage.contentTruncated && <Alert type="warning" message="部分消息因长度限制未完整分析，结论可能不完整。" />}
				{batch.result.omittedItems > 0 && <Alert type="warning" message="部分模型结论引用无效，已隐藏；本次结果可能不完整。" />}
				{batch.result.coverage.analyzedMessages === 0 ? <Empty description="本段没有可分析的文字消息" /> : <>
					{sections.map(([key, title]) => <section key={key} className={styles.section}>
						<h3>{title}</h3>
						{batch.result[key].length ? <ul>{batch.result[key].map((item, index) => renderItem(item, index))}</ul>
							: <p className={styles.meta}>本段未提取到有来源支持的条目。</p>}
					</section>)}
					<section className={styles.section}>
						<h3>{fileMode ? "针对文件提问" : "针对本段提问"}</h3>
						<p className={styles.meta}>{fileMode ? '例如：需要提交什么材料？截止日期是什么时候？提问只分析已提取的文字。' : '例如：为什么延期？最终采用哪个方案？提问只分析当前分段。'}</p>
						{batch.answers.map((answer, index) => <div key={index} className={styles.answer}>
							<strong>{answer.question}</strong>
							{answer.omittedItems > 0 && <p>部分结论引用无效，已隐藏；本次回答可能不完整。</p>}
							{answer.items.length ? <ul>{answer.items.map((item, itemIndex) => renderItem(item, itemIndex, true))}</ul>
								: <p>未能从本段内容中找到有来源支持的答案。请补充具体问题或回顾其他分段。</p>}
						</div>)}
						<form onSubmit={event => { event.preventDefault(); if (question.trim()) void run('ask', question.trim()); }}>
							<textarea aria-label="会话回顾追问" maxLength={1500} rows={3} value={question} disabled={loading}
								onChange={event => setQuestion(event.target.value)} />
							<Button htmlType="submit" disabled={loading || !question.trim()}>提问</Button>
						</form>
					</section>
				</>}
				{batch.result.coverage.hasEarlier && active === batches.length - 1 && <Button disabled={loading}
					onClick={() => void run('earlier')}>继续回顾更早消息</Button>}
			</>}
	</>;
	if (inline) return <div hidden={!inline.active} role="dialog" aria-label={`会话回顾 · ${name}`}>{body}</div>;
	return <>
		<Button className={styles.trigger} onClick={() => setOpen(true)}>帮我跟上</Button>
		<Drawer title={`会话回顾 · ${name}`} open={open} onClose={close} width="min(520px, 100vw)"
			className={styles.drawer} mask={false}>{body}</Drawer>
	</>;
}

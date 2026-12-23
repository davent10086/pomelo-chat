import request from '@/utils/request';
import { officeText } from './office';
import { getAuthorizedMediaURL } from '@/utils/media-url';

const maxBytes = 10 * 1024 * 1024;
const maxText = 48000;
const checkSize = (size: number) => {
	if (size > maxBytes) throw new Error('文件或解压后的正文超过 10 MB');
};

async function readAttachment(path: string, signal: AbortSignal) {
	if (!path.startsWith('/uploads/')) throw new Error('仅支持聊天中已上传的文件');
	const response = await fetch(await getAuthorizedMediaURL(path), { signal, redirect: 'error' });
	if (!response.ok || !response.body) throw new Error('附件不可用，请检查访问权限');
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			checkSize(size += value.length);
			chunks.push(value);
		}
	} finally { await reader.cancel(); }
	return new Blob(chunks);
}

const canvasFor = (width: number, height: number) => {
	const canvas = document.createElement('canvas');
	canvas.width = Math.ceil(width);
	canvas.height = Math.ceil(height);
	return canvas;
};

async function recognize(canvas: HTMLCanvasElement, signal: AbortSignal) {
	for (const quality of [0.9, 0.72, 0.5]) {
		const image = canvas.toDataURL('image/jpeg', quality).split(',')[1];
		if (!image || image.length > 1600000) continue;
		const result = await request.post<unknown, { text: string }>('/assistant/agent/ocr', { image }, { signal, timeout: 125000 });
		if (result.data.code !== 200) throw new Error('OCR 失败：' + result.data.message);
		return result.data.data.text;
	}
	throw new Error('图片过大，请降低分辨率后重试');
}

async function imageText(bytes: Uint8Array, signal: AbortSignal) {
	const bitmap = await createImageBitmap(new Blob([bytes]));
	try {
		const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
		const canvas = canvasFor(bitmap.width * scale, bitmap.height * scale);
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = '#fff';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
		return await recognize(canvas, signal);
	} finally { bitmap.close(); }
}

type Progress = (message: string) => void;
async function pdfText(bytes: Uint8Array, signal: AbortSignal, progress: Progress, forceOcr: boolean) {
	const pdf = await import('pdfjs-dist');
	pdf.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
	signal.throwIfAborted();
	const task = pdf.getDocument({ data: bytes, useWorkerFetch: false });
	const stop = () => { void task.destroy(); };
	signal.addEventListener('abort', stop);
	let text = '';
	let scanned = 0;
	try {
		const doc = await task.promise;
		if (forceOcr && doc.numPages > 8) throw new Error('全部页面使用 OCR 时最多支持 8 页，请拆分文件');
		if (doc.numPages > 200) throw new Error('PDF 超过 200 页，请拆分后分析');
		for (let i = 1; i <= doc.numPages && text.length <= maxText; i++) {
			signal.throwIfAborted();
			const page = await doc.getPage(i);
			const content = await page.getTextContent();
			let line = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join(' ').trim();
			if (forceOcr || !line) {
				if (++scanned > 8) throw new Error('单次最多识别 8 页扫描内容，请拆分 PDF 后重试');
				progress('OCR 正在识别第 ' + i + ' / ' + doc.numPages + ' 页');
				const { width, height } = page.getViewport({ scale: 1 });
				const viewport = page.getViewport({ scale: Math.min(3, 2000 / Math.max(width, height)) });
				const canvas = canvasFor(viewport.width, viewport.height);
				await page.render({ canvas, viewport }).promise;
				line = await recognize(canvas, signal);
			}
			if (line) text += '第 ' + i + ' 页\n' + line + '\n';
			page.cleanup();
		}
		return { raw: text, scanned };
	} finally {
		signal.removeEventListener('abort', stop);
		await task.destroy();
	}
}

interface DocumentSnapshot {
	name: string;
	text: string;
	scanned: number;
	truncated: boolean;
	attachmentBytes?: Uint8Array;
}
export async function extractDocument(source: File | { name: string; path: string }, signal: AbortSignal,
	progress: Progress, forceOcr = false, previous?: DocumentSnapshot): Promise<DocumentSnapshot> {
	const name = source.name;
	if (!/\.(pdf|docx|xlsx|png|jpe?g|webp|txt|md|csv|json|log|tsv)$/i.test(name)) throw new Error('不支持此文件格式');
	const blob = source instanceof File ? source : await readAttachment(source.path, signal);
	checkSize(blob.size);
	const bytes = new Uint8Array(await blob.arrayBuffer());
	signal.throwIfAborted();
	if (previous) {
		const stored = previous.attachmentBytes;
		if (!stored || stored.length !== bytes.length || !stored.every((value, i) => value === bytes[i]))
			throw new Error('附件内容已变化，请重新分析');
		return previous;
	}
	const attachmentBytes = source instanceof File ? undefined : bytes.slice();
	let raw: string;
	let scanned = 0;
	if (/\.pdf$/i.test(name)) ({ raw, scanned } = await pdfText(bytes, signal, progress, forceOcr));
	else if (/\.(png|jpe?g|webp)$/i.test(name)) {
		progress('OCR 正在识别图片文字…');
		raw = await imageText(bytes, signal);
		scanned = 1;
	} else if (/\.(docx|xlsx)$/i.test(name)) raw = await officeText(bytes, /\.xlsx$/i.test(name));
	else raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	const text = raw.trim();
	if (!text || text.includes('\0')) throw new Error('未找到可分析的文字，请检查文件内容和清晰度');
	return { name, scanned, attachmentBytes, text: text.slice(0, maxText), truncated: text.length > maxText };
}

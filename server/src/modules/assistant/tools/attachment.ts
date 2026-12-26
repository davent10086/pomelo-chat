import { isReadyMessageAttachment } from '../../../read-models/file-access';
import { realpath, open } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { uploadRoot } from '../../../infrastructure/file-storage';
import { uploadPath } from '../../files/public';
import { messageContextById } from '../../messaging/public';
import { recognizeImage, validatedImage } from '../ocr';
import { ToolExecutionError } from './tool-runtime';

const unavailable = () =>
	new ToolExecutionError('TARGET_UNAVAILABLE', 'Attachment unavailable or unsupported.');
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_TEXT = 16000;

// Reject oversized raster images before the native decoder allocates a bitmap.
function checkDimensions(bytes: Buffer, png: boolean) {
	const check = (width: number, height: number) => {
		if (!width || !height || width * height > 24000000 || Math.max(width, height) > 20000)
			throw unavailable();
	};
	if (png && bytes.length >= 24) return check(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
	for (let i = 2; !png && i + 9 < bytes.length && bytes[i] === 255; ) {
		const code = bytes[i + 1];
		if (code === 255) {
			i++;
			continue;
		}
		const length = bytes.readUInt16BE(i + 2);
		if (length < 2 || i + 2 + length > bytes.length) break;
		if ([192, 193, 194].includes(code) && length >= 8)
			return check(bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5));
		i += 2 + length;
	}
	throw unavailable();
}

export async function extractAttachment(bytes: Buffer, ext: string, signal?: AbortSignal) {
	signal?.throwIfAborted();
	if (!bytes.length || bytes.length > MAX_BYTES) throw unavailable();
	if (['.txt', '.csv', '.md', '.json', '.log'].includes(ext)) {
		const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		return { text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
	}
	if (ext === '.pdf' && bytes.subarray(0, 5).toString() === '%PDF-') {
		const pdf: typeof import('pdfjs-dist') = require('pdfjs-dist/legacy/build/pdf.mjs');
		const job = pdf.getDocument({
			data: new Uint8Array(bytes),
			useSystemFonts: false,
			disableFontFace: true
		});
		try {
			const doc = await job.promise;
			let text = '';
			for (let page = 1; page <= Math.min(12, doc.numPages) && text.length < MAX_TEXT; page++) {
				signal?.throwIfAborted();
				const data = await (await doc.getPage(page)).getTextContent();
				text += data.items.map(item => ('str' in item ? item.str : '')).join(' ') + '\n';
			}
			if (!text.trim()) throw unavailable();
			return {
				text: text.slice(0, MAX_TEXT),
				truncated: doc.numPages > 12 || text.length > MAX_TEXT
			};
		} finally {
			await job.destroy();
		}
	}
	if (['.jpeg', '.jpg', '.png'].includes(ext)) {
		// Never pass a path, URL or arbitrary SVG to the image decoder.
		const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
		if (!png && bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') throw unavailable();
		checkDimensions(bytes, png);
		const { createCanvas, loadImage } = await import('@napi-rs/canvas');
		const img = await loadImage(bytes);
		if (!img.width || !img.height || img.width * img.height > 24000000) throw unavailable();
		const scale = Math.min(1, 1400 / Math.max(img.width, img.height));
		const canvas = createCanvas(
			Math.max(1, Math.round(img.width * scale)),
			Math.max(1, Math.round(img.height * scale))
		);
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = 'white';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		const image = validatedImage((await canvas.encode('jpeg', 80)).toString('base64'));
		if (!image) throw unavailable();
		const text = await recognizeImage(image, signal);
		return { text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
	}
	throw unavailable();
}

export async function readAttachment(
	userId: number,
	messageId: number,
	signal?: AbortSignal,
	roomScope?: string | ReadonlySet<string>
) {
	const lookup = async () => {
		const page = await messageContextById(userId, messageId, 0, 0, roomScope);
		const row = page?.messages.find(m => m.id === messageId);
		if (
			!row ||
			(roomScope &&
				(typeof roomScope === 'string' ? row.room !== roomScope : !roomScope.has(row.room))) ||
			row.recalled_at ||
			!['file', 'image'].includes(row.media_type) ||
			!uploadPath(row.content) ||
			!(await isReadyMessageAttachment(messageId, row.content))
		)
			throw unavailable();
		return row;
	};
	const row = await lookup();
	const root = await realpath(uploadRoot);
	const file = await realpath(resolve(root, row.content.slice('/uploads/'.length)));
	if (!file.startsWith(root + sep)) throw unavailable();
	const handle = await open(file, 'r');
	let bytes: Buffer;
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.size > MAX_BYTES) throw unavailable();
		bytes = await handle.readFile();
	} finally {
		await handle.close();
	}
	const timeout = AbortSignal.timeout(45000);
	const result = await extractAttachment(
		bytes,
		extname(file),
		signal ? AbortSignal.any([signal, timeout]) : timeout
	);
	if ((await lookup()).content !== row.content) throw unavailable();
	return { messageId, room: row.room, fileName: row.file_name || '', ...result };
}

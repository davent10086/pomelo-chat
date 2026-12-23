const elements = (root: Document | Element, tag: string) => Array.from(root.getElementsByTagNameNS('*', tag));
const runs = (node: Element) => elements(node, 't').map(t => t.textContent).join('');

// Read only the Office parts we need, with a shared inflated-size limit.
export async function officeText(bytes: Uint8Array, excel: boolean) {
	const { Unzip, UnzipInflate } = await import('fflate');
	const entries = new Map<string, Uint8Array[]>();
	let size = 0;
	const archive = new Unzip(file => {
		if (excel ? !/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(file.name)
			: file.name !== 'word/document.xml') return;
		if (entries.has(file.name) || entries.size >= 103) throw new Error('文档结构无效或工作表超过 100 张');
		const parts: Uint8Array[] = [];
		entries.set(file.name, parts);
		file.ondata = (error, data) => {
			if (error) throw error;
			if ((size += data.length) > 10 * 1024 * 1024) throw new Error('解压后的正文超过 10 MB，请拆分文件');
			parts.push(data);
		};
		file.start();
	});
	archive.register(UnzipInflate);
	for (let i = 0; i < bytes.length; i += 4096)
		archive.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
	const read = async (path: string) => {
		const xml = await new Blob(entries.get(path) || []).text();
		if (!xml || /<!DOCTYPE/i.test(xml)) throw new Error('不支持此文档结构');
		const doc = new DOMParser().parseFromString(xml, 'application/xml');
		if (doc.querySelector('parsererror')) throw new Error('文件格式错误');
		return doc;
	};
	if (!excel) return elements(await read('word/document.xml'), 'p').map(runs).join('\n');
	const shared = entries.has('xl/sharedStrings.xml') ? elements(await read('xl/sharedStrings.xml'), 'si').map(runs) : [];
	const paths = new Map(elements(await read('xl/_rels/workbook.xml.rels'), 'Relationship')
		.map(rel => [rel.getAttribute('Id'), rel.getAttribute('Target') || '']));
	let output = '';
	for (const sheet of elements(await read('xl/workbook.xml'), 'sheet')) {
		if ((sheet.getAttribute('state') || 'visible') !== 'visible') continue;
		const target = paths.get(sheet.getAttribute('r:id'));
		if (!target) continue;
		const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
		if (!entries.has(path)) continue;
		const doc = await read(path);
		const hidden = elements(doc, 'col').filter(col => ['1', 'true'].includes(col.getAttribute('hidden') || ''))
			.map(col => [Number(col.getAttribute('min')), Number(col.getAttribute('max'))]);
		let first = true;
		for (const row of elements(doc, 'row')) {
			if (['1', 'true'].includes(row.getAttribute('hidden') || '')) continue;
			let rowStart = true;
			for (const c of elements(row, 'c')) {
				const ref = c.getAttribute('r') || '';
				const column = Array.from(ref.match(/^[A-Z]+/)?.[0] || '').reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
				if (hidden.some(([min, max]) => column >= min && column <= max)) continue;
				const type = c.getAttribute('t');
				const raw = elements(c, 'v')[0]?.textContent || '';
				const value = type === 'inlineStr' ? runs(c) : type === 's' && raw ? shared[Number(raw)]
					: type === 'b' ? (raw === '1' ? 'TRUE' : 'FALSE') : raw;
				if (!value) continue;
				if (first) output += '\n工作表：' + sheet.getAttribute('name');
				output += (rowStart ? '\n' : ' | ') + ref + '=' + value;
				first = rowStart = false;
				if (output.length > 48100) return output;
			}
		}
	}
	return output;
}

// @tags ai-live assistant document
import { test, expect } from '@playwright/test';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setup, login } from '../../e2e/helpers/chat';

function exampleWorkbook() {
	const { zipSync, strToU8 } = createRequire(path.resolve('client/package.json'))('fflate');
	return Buffer.from(zipSync({
		'xl/workbook.xml': strToU8('<workbook xmlns:r="urn:r"><sheets><sheet name="采购" r:id="rId1"/><sheet name="内部" state="hidden" r:id="rId2"/></sheets></workbook>'),
		'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>'),
		'xl/sharedStrings.xml': strToU8('<sst><si><t>采购总金额（元）</t></si></sst>'),
		'xl/worksheets/sheet1.xml': strToU8('<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>8136</v></c></row></sheetData></worksheet>'),
		'xl/worksheets/sheet2.xml': strToU8('<worksheet><sheetData><row><c r="A1"><v>9999</v></c></row></sheetData></worksheet>')
	}));
}

test('drag XLSX, image and scanned PDF, then ask Qwen with source citations', async ({ page, context }) => {
	test.setTimeout(300000);
	const { api, a, room } = await setup();
	try {
		const fixture = await context.newPage();
		await fixture.setViewportSize({ width: 720, height: 180 });
		await fixture.setContent('<h1>Invoice total: 6729 CNY</h1>');
		const png = await fixture.screenshot();
		await fixture.setContent('<img src="data:image/png;base64,' + png.toString('base64') + '">');
		const pdf = await fixture.pdf({ width: '760px', height: '220px' });
		await fixture.close();
		await login(page, a, room);
		await page.getByRole('button', { name: '打开柚子助手', exact: true }).click();
		await page.getByRole('button', { name: '帮我跟上' }).click();
		const panel = page.getByRole('dialog', { name: /会话回顾/ });
		await panel.getByText('文件问答', { exact: true }).click();
		let calls = 0;
		page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/agent/ocr')) calls++; });
		for (const [name, data, expected] of [
			['purchase.xlsx', exampleWorkbook(), '8136'], ['invoice.png', png, '6729'], ['scan.pdf', pdf, '6729']
		] as const) {
			const before = calls;
			const transfer = await page.evaluateHandle(({ name, data }) => {
				const dt = new DataTransfer();
				dt.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name));
				return dt;
			}, { name, data: data.toString('base64') });
			await panel.getByLabel('选择本地文件').dispatchEvent('drop', { dataTransfer: transfer });
			await expect(panel.getByText(name, { exact: true })).toBeVisible();
			expect(calls).toBe(before);
			const run = async (button: string) => {
				const response = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/agent/review'), { timeout: 130000 });
				await panel.getByRole('button', { name: button === '提问' ? /提\s*问/ : button, exact: true }).click();
				const r = await response;
				const doc = r.request().postDataJSON().document;
				expect(doc.text).toContain(expected);
				expect(doc.text).not.toContain('9999');
				expect(Object.keys(doc).sort()).toEqual(['name', 'text']);
				const body = await r.json();
				expect(body.code, JSON.stringify(body)).toBe(200);
				return body.data;
			};
			await run('分析文件');
			await panel.getByLabel('会话回顾追问').fill('文件中列出的总金额是多少？请使用阿拉伯数字，不加千位分隔符。');
			const result = await run('提问');
			expect(result.answer[0].text.replace(/,/g, '')).toContain(expected);
			expect(result.answer[0].sources[0].content).toContain(expected);
			await panel.locator('details summary').last().click();
			await expect(panel.locator('details[open]')).toContainText(expected);
			expect(calls - before).toBe(name.endsWith('xlsx') ? 0 : 1);
			console.log(name, result.answer[0].text, 'OCR calls:', calls - before);
		}
	} finally { await api.dispose(); }
});

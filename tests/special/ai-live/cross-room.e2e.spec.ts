// @tags ai-live assistant
import { test, expect } from '@playwright/test';
import { setup, login, connectFriends } from '../../e2e/helpers/chat';
import type { ReviewResult } from '../../../client/src/components/ConversationReview/types';

test('Qwen summarizes two actual rooms with distinct sources and navigates to a cited message', async ({ page }) => {
	const { api, a, room, create } = await setup();
	try {
		const other = await connectFriends(api, a, await create(3));
		await login(page, a, room);
		for (const [id, message] of [[room, '确认采购计划：采购键盘共 36 个。'], [other, '物流安排已确定：由小陈负责运输键盘。']]) {
			await page.locator('[id="chatList_' + id + '"]').click();
			const input = page.getByLabel('消息输入框');
			await input.fill(message);
			await input.press('Enter');
			await expect(page.locator('[data-message-id]').filter({ hasText: message })).toBeVisible();
		}
		await page.getByRole('button', { name: '打开柚子助手', exact: true }).click();
		await page.getByRole('button', { name: '帮我跟上' }).click();
		const panel = page.getByRole('dialog', { name: /会话回顾/ });
		await panel.locator('.ant-select-selector').click();
		await page.locator('.ant-select-item-option').first().click();
		await page.keyboard.press('Escape');
		const pending = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/agent/review'), { timeout: 90000 });
		await panel.getByRole('button', { name: '跨会话总结' }).click();
		const body = await (await pending).json();
		expect(body.code).toBe(200);
		const review = body.data as ReviewResult;
		const items = [...review.topics, ...review.actions, ...review.decisions];
		const sources = items.flatMap(item => item.sources);
		expect(new Set(sources.map(s => s.room))).toEqual(new Set([room, other]));
		expect(items.map(i => i.text).join('')).toMatch(/36|三十六/);
		expect(items.map(i => i.text).join('')).toContain('小陈');
		const source = sources.find(s => s.room === room)!;
		await panel.getByRole('button', { name: new RegExp('查看来源消息 ' + source.id + '：') }).first().click();
		await expect(page.getByRole('button', { name: '返回最新消息', exact: true })).toBeVisible();
		await expect(page.locator('[data-message-id="' + source.id + '"]')).toBeVisible();
	} finally { await api.dispose(); }
});

// @tags regression assistant
import { test, expect } from "@playwright/test";
import { setup, login } from "./helpers/chat";

test.setTimeout(30000);

test('AI failure is marked explicitly and releases the stream lock for another question', async ({ page }) => {
  const { api, a } = await setup();
  let calls = 0;
  await page.route('**/assistant/agent/stream', async route => {
    if (++calls === 1) await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 1008, message: 'injected model outage' }) });
    else await route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ content: '服务恢复后的回答', actions: [] })}\n\ndata: [DONE]\n\n` });
  });
  try {
    await login(page, a);
    await page.locator(`[id="chatList_ai_${a.info.id}"]`).click();
    const input = page.getByLabel('消息输入框');
    await input.fill('第一次问题'); await input.press('Enter');
    await expect(page.getByLabel(/生成失败/)).toBeVisible();
    await input.fill('再试一次'); await input.press('Enter');
    await expect(page.locator('[data-message-index]').getByText('服务恢复后的回答', { exact: true })).toBeVisible();
    expect(calls).toBe(2);
  } finally { await api.dispose(); }
});

test('accepted AI questions clear immediately and late completion preserves identical new drafts', async ({ page }) => {
  const { api, a } = await setup();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let calls = 0;
  await page.route('**/assistant/agent/stream', async route => {
    calls++;
    await blocked;
    await route.fulfill({ contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({ content: '已完成的 AI 回答', actions: [] })}\n\ndata: [DONE]\n\n`
    });
  });
  try {
    await login(page, a);
    await page.locator(`[id="chatList_ai_${a.info.id}"]`).click();
    const input = page.getByLabel('消息输入框');
    await input.fill('你玩不玩原神');
    await input.press('Enter');
    await expect.poll(() => calls).toBe(1);
    await expect(page.getByText('正在准备回答', { exact: true })).toBeVisible();
    await expect(input).toHaveValue('');
    // Retyping the same text is a new draft; rejected submissions must keep it.
    await input.fill('你玩不玩原神');
    await input.press('Enter');
    await expect(input).toHaveValue('你玩不玩原神');
    expect(calls).toBe(1);
    release();
    await expect(page.locator('[data-message-index]').getByText('已完成的 AI 回答', { exact: true })).toBeVisible();
    await expect(page.getByText('正在准备回答', { exact: true })).toHaveCount(0);
    await expect(input).toHaveValue('你玩不玩原神');
  } finally { release(); await api.dispose(); }
});

test("reply suggestions ignore cancelled requests and keyboard selection inserts the selected item", async ({ page }) => {
  const { api, a, room } = await setup();
  let release!: () => void;
  let releaseCancel!: () => void;
  let delayed = false;
  let cancelStarted = false;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const cancelWait = new Promise<void>(resolve => { releaseCancel = resolve; });
  await page.route("**/assistant/agent", async route => {
    const input = String(route.request().postDataJSON().input);
    if (input.endsWith("服务异常")) return route.fulfill({ status: 503, json: {code: 503} });
    if (input.endsWith("旧草稿")) { delayed = true; await wait; }
    if (input.endsWith("取消草稿")) { cancelStarted = true; await cancelWait; }
    await route.fulfill({ json: { code: 200, data: {
      content: "回复建议", replySuggestions: input.endsWith("旧草稿") ? ["过期候选"] : ["候选甲", "候选乙"]
    } } }).catch(() => undefined);
  });
  try {
    await login(page, a, room);
    const input = page.getByLabel("消息输入框");
    await input.fill("旧草稿");
    await input.press("Tab");
    await expect.poll(() => delayed).toBe(true);
    await input.fill("新草稿");
    release();
    await page.waitForTimeout(200);
    await expect(page.getByText("候选回复", { exact: true })).toHaveCount(0);
    await expect(input).toHaveValue("新草稿");
    await input.press("Tab");
    await expect(page.getByText("候选回复", { exact: true })).toBeVisible();
    await input.press("Tab");
    await input.press("ArrowRight");
    await expect(input).toHaveValue("新草稿候选乙");
    await expect(page.getByText("候选回复", { exact: true })).toHaveCount(0);
    await input.press("Tab");
    await expect(page.getByText("候选回复", { exact: true })).toBeVisible();
    await input.press("Escape");
    await expect(page.getByText("候选回复", { exact: true })).toHaveCount(0);
    await input.fill("取消草稿");
    await input.press("Tab");
    await expect.poll(() => cancelStarted).toBe(true);
    await input.press("Escape");
    releaseCancel();
    await page.waitForTimeout(200);
    await expect(page.getByText("候选回复", { exact: true })).toHaveCount(0);
    await expect(input).toHaveValue("取消草稿");
    await input.fill("服务异常");
    const failure = page.waitForResponse(response => response.url().endsWith('/assistant/agent') && response.status() === 503);
    await input.press("Tab");
    await failure;
    await expect(input).toHaveValue("服务异常");
    await expect(page.getByText("候选回复", { exact: true })).toHaveCount(0);
  } finally { release(); releaseCancel(); await api.dispose(); }
});

test("assistant actions preserve task selection, query uncertain writes and retry only on request", async ({ page }) => {
  const { api, a, room } = await setup();
  const confirmations: Array<{ confirmationId: string; taskIndexes?: number[] }> = [];
  const cancellations: string[] = [];
  let candidate = 0;
  let memoryProposal = 0;
  let memoryDeleted = false;
  let releaseConfirm!: () => void;
  const confirmWait = new Promise<void>(resolve => { releaseConfirm = resolve; });
  let started = false;
  await page.route("**/assistant/agent", route => route.fulfill({ json: { code: 200, data: { content: "", replySuggestions: [] } } }));
  await page.route("**/assistant/tasks", route => route.fulfill({ json: { code: 200, data: { tasks: [] } } }));
  await page.route("**/assistant/agent/task-candidates", route => {
    candidate++;
    return route.fulfill({ json: { code: 200, data: {
      todos: [{ title: "事项甲", sources: [] }, { title: "事项乙", sources: [] }],
      action: { type: "create_tasks", requiresConfirmation: true, payload: {}, confirmationId: `tasks-${candidate}` }
    } } });
  });
  await page.route("**/assistant/actions/*", async route => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    if (id === "confirm") {
      const body = route.request().postDataJSON();
      confirmations.push(body);
      if (body.confirmationId === "memory-2") memoryDeleted = true;
      if (body.confirmationId === "tasks-1") {
        started = true;
        await confirmWait;
        await route.fulfill({ status: 503, json: { code: 1001 } });
        return;
      }
      await route.fulfill({ json: { code: 200, data: { confirmationId: body.confirmationId, type: "create_tasks", status: "completed" } } });
    } else if (id === "cancel") {
      cancellations.push(route.request().postDataJSON().confirmationId);
      await route.fulfill({ json: { code: 200, data: {} } });
    } else {
      await route.fulfill({ json: { code: 200, data: {
        confirmationId: id, type: "create_tasks", status: id === "tasks-1" ? "completed" : "pending", retryable: id === "tasks-2"
      } } });
    }
  });
  await page.route("**/assistant/agent/stream", route => route.fulfill({ contentType: "text/event-stream",
    body: `data: ${JSON.stringify({ content: "这里是待确认草稿", actions: [{
      type: "send_message", requiresConfirmation: true, payload: { content: "草稿" }, confirmationId: "message-1"
    }] })}\n\ndata: [DONE]\n\n`
  }));
  await page.route("**/assistant/agent/tools/call", route => {
    const name = route.request().postDataJSON().name;
    if (name === "forget_memory") memoryProposal++;
    return route.fulfill({ json: { code: 200, data: { name, result: name === "search_memory"
      ? { memories: memoryDeleted ? [] : [{ id: 1, content: "保留的记忆" }] }
      : { type: "forget_memory", confirmationId: `memory-${memoryProposal}`, payload: { content: "保留的记忆" } }
    } } });
  });
  try {
    await login(page, a, room);
    await page.locator(`[id="chatList_ai_${a.info.id}"]`).click();
    await page.getByRole("button", { name: "打开助手工具", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "柚子助手工具面板" });
    await panel.getByRole("tab", { name: "待办", exact: true }).click();
    await panel.getByLabel("选择聊天会话").selectOption(room);
    await panel.getByRole("button", { name: "整理事项" }).click();
    await panel.getByRole("checkbox", { name: "事项乙" }).check();
    await panel.getByRole("button", { name: "确认保存所选" }).click();
    await expect.poll(() => started).toBe(true);
    await expect(panel.getByRole("button", { name: "查询结果／重试确认" })).toBeDisabled();
    expect(confirmations).toEqual([{ confirmationId: "tasks-1", taskIndexes: [1] }]);
    releaseConfirm();
    await expect(panel.getByText("已完成", { exact: true })).toBeVisible();
    expect(confirmations).toHaveLength(1);
    await panel.getByRole("button", { name: "整理事项" }).click();
    await expect(panel.getByText("待确认", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "查询结果／重试确认" }).click();
    await expect(panel.getByText("已完成", { exact: true })).toBeVisible();
    expect(confirmations[1]).toEqual({ confirmationId: "tasks-2" });
    await panel.getByRole("button", { name: "整理事项" }).click();
    await panel.getByRole("button", { name: /^取\s*消$/ }).click();
    await expect(panel.getByText("已取消", { exact: true })).toBeVisible();
    expect(cancellations).toEqual(["tasks-3"]);
    await page.getByLabel("消息输入框").fill("生成一个草稿");
    await page.getByLabel("消息输入框").press("Enter");
    await panel.getByRole("button", { name: "确认发送" }).click();
    await expect(panel.getByRole("button", { name: "确认发送" })).toHaveCount(0);
    expect(confirmations[2]).toEqual({ confirmationId: "message-1" });
    await panel.getByRole("tab", { name: "记忆", exact: true }).click();
    await panel.getByRole("button", { name: "管理记忆" }).click();
    const memories = page.getByRole("dialog").filter({ has: page.getByText("AI 记忆管理", { exact: true }) });
    await memories.getByRole("button", { name: /删\s*除/ }).click();
    const confirmation = page.getByRole("dialog").filter({ hasText: "确认删除这条记忆？" });
    await confirmation.getByRole("button", { name: /取\s*消/ }).click();
    await expect.poll(() => cancellations).toEqual(["tasks-3", "memory-1"]);
    await expect(memories.getByText("保留的记忆", { exact: true })).toBeVisible();
    expect(confirmations).toHaveLength(3);
    await memories.getByRole("button", { name: /删\s*除/ }).click();
    await page.getByRole("dialog").filter({ hasText: "确认删除这条记忆？" }).getByRole("button", { name: /删\s*除/ }).click();
    await expect(memories.getByText("暂无长期记忆", { exact: true })).toBeVisible();
    expect(confirmations[3]).toEqual({ confirmationId: "memory-2" });
  } finally { releaseConfirm(); await api.dispose(); }
});


test('suggestion chips and Copilot use one scoped cursor insertion path', async ({ page }) => {
  const { api, a, room } = await setup();
  await page.route('**/assistant/agent', route => route.fulfill({ json: { code: 200, data: { content: '建议', replySuggestions: ['统一建议'] } } }));
  await page.route('**/assistant/agent/stream', route => route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ content: '回答', replySuggestions: ['面板建议'], todos: [], actions: [] })}\n\ndata: [DONE]\n\n` }));
  try {
    await login(page, a, room);
    const input = page.getByLabel('消息输入框');
    await input.fill('触发建议');
    await input.press('Enter');
    const chip = page.getByRole('button', { name: '统一建议', exact: true });
    await page.getByRole('button', { name: '下一步建议', exact: true }).click();
    await expect(chip).toBeVisible();
    await input.fill('AB');
    await input.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(1, 1));
    await chip.click();
    await expect(input).toHaveValue('A统一建议B');
    await page.getByRole('button', { name: '下一步建议', exact: true }).click();
    await chip.click();
    await expect(input).toHaveValue('A统一建议统一建议B');
    await page.locator(`[id="chatList_ai_${a.info.id}"]`).click();
    await expect(input).toHaveValue('');
    await input.fill('提问');
    await input.press('Enter');
    await page.getByRole('button', { name: '打开助手工具', exact: true }).click();
    await page.getByRole('complementary', { name: '柚子助手工具面板' }).getByRole('button', { name: '面板建议', exact: true }).click();
    await expect(input).toHaveValue('面板建议');
    await page.locator(`[id="chatList_${room}"]`).click();
    await expect(input).toHaveValue('A统一建议统一建议B');
  } finally { await api.dispose(); }
});

test('assistant activity follows concurrent tools without replacing streamed text or persisting notices', async ({ page }) => {
  const { api, a } = await setup();
  try {
    await login(page, a);
    await page.locator('[id="chatList_ai_' + a.info.id + '"]').click();
    await page.evaluate(() => {
      const original = window.fetch;
      window.fetch = (url, options) => {
        if (!String(url).endsWith('/assistant/agent/stream')) return original(url, options);
        const stream = new ReadableStream({
          start(controller) {
            window.addEventListener('assistant-frame', event => {
              const frame = (event as CustomEvent<string>).detail;
              if (frame) controller.enqueue(new TextEncoder().encode(frame));
              else controller.close();
            });
          }
        });
        return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
      };
    });
    const emit = (frame: string) => page.evaluate(detail => {
      window.dispatchEvent(new CustomEvent('assistant-frame', { detail }));
    }, frame);
    const tool = (type: string, tool: string) => emit('event: agent\ndata: ' + JSON.stringify({ type, tool }) + '\n\n');
    const input = page.getByLabel('消息输入框');
    await input.fill('查看记录并整理待办');
    await input.press('Enter');
    const message = page.locator('[data-message-index]').last();
    await expect(message).toContainText('正在准备回答');
    await tool('tool_started', 'search_messages');
    await expect(message).toContainText('正在查找聊天记录');
    await tool('tool_started', 'search_tasks');
    await expect(message).toContainText('正在核对待办（2 项并行）');
    await tool('tool_completed', 'search_tasks');
    await expect(message).toContainText('正在查找聊天记录');
    await tool('tool_completed', 'search_messages');
    await emit('event: delta\ndata: {"delta":"找到三项"}\n\n');
    await expect(message).toContainText('找到三项');
    await expect(message.getByRole('status')).toHaveCount(0);
    await tool('tool_started', 'mcp_private_name');
    await expect(message).toContainText('正在调用外部工具');
    await expect(message).toContainText('找到三项');
    await expect(message).not.toContainText('mcp_private_name');
    await emit('data: {"content":"找到三项待办","actions":[]}\n\ndata: [DONE]\n\n');
    await emit('');
    await expect(message).toContainText('找到三项待办');
    await expect(message.getByRole('status')).toHaveCount(0);
  } finally { await api.dispose(); }
});

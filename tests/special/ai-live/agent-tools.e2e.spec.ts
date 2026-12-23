// @tags ai-live assistant
import { test, expect } from "@playwright/test";
import { setup, login, connectFriends } from "../../e2e/helpers/chat";

test("live agent chooses tools, verifies two rooms and previews changes without writing", async ({
  page,
}) => {
  test.setTimeout(240000);
  const { api, a, room, create } = await setup();
  const headers = { Authorization: "Bearer " + a.token };
  const metrics: Array<Record<string, unknown>> = [];
  let priorErrors = 0;
  const finishCase = () => {
    if (metrics.length)
      metrics[metrics.length - 1].passed =
        test.info().errors.length === priorErrors;
    priorErrors = test.info().errors.length;
  };
  const ask = async (label: string, input: string, current?: string, recentMessagesText?: string) => {
    finishCase();
    const start = Date.now();
    const response = await api.post("assistant/agent/stream", {
      headers,
      timeout: 125000,
      data: {
        input,
        room: current,
        context: {
          currentChatType: current ? "private" : "assistant",
          memoryEnabled: false, recentMessagesText,
        },
      },
    });
    expect(response.status()).toBe(200);
    const stream = await response.text();
    const result = stream
      .split("\n\n")
      .filter((s) => s.startsWith("data: {"))
      .map((s) => JSON.parse(s.slice(6)))
      .at(-1);
    const trace = (result?.toolTrace || []).map(
      (t: { tool: string; status: string }) =>
        t.tool + (t.status === "success" ? "" : "!"),
    );
    const usage = result?.usage;
    const inputRate = Number(process.env.EVAL_INPUT_PER_MILLION);
    const outputRate = Number(process.env.EVAL_OUTPUT_PER_MILLION);
    const priced =
      usage &&
      usage.measuredCalls === usage.modelCalls &&
      Number.isFinite(inputRate) &&
      Number.isFinite(outputRate);
    metrics.push({
      label,
      trace,
      ms: Date.now() - start,
      ...usage,
      estimatedCost: priced
        ? (inputRate * usage.inputTokens + outputRate * usage.outputTokens) /
          1e6
        : null,
    });
    console.log("usage", label, JSON.stringify(usage));
    console.log(
      "[live-tools]",
      label,
      Date.now() - start,
      trace.join(","),
      "metadata=" + stream.includes('\"agent\":\"metadata\"'),
    );
    expect.soft(stream.includes("[DONE]"), label).toBeTruthy();
    return {
      ...result,
      trace,
      metadata: stream.includes('\"agent\":\"metadata\"'),
      actions: result?.actions || [],
    };
  };
  try {
    const other = await connectFriends(api, a, await create(3));
    const auth = page.waitForResponse(
      (r) => r.url().endsWith("/auth/login") && r.request().method() === "POST",
    );
    await login(page, a, room);
    headers.Authorization = "Bearer " + (await (await auth).json()).data.token;
    for (const [id, text] of [
      [room, "紫藤项目确定采购 47 个展示架。"],
      [other, "紫藤项目的物流取件码是 ZT8516。"],
    ]) {
      await page.locator('[id="chatList_' + id + '"]').click();
      const input = page.getByLabel("消息输入框");
      await input.fill(text);
      await input.press("Enter");
      await expect(
        page.locator("[data-message-id]").filter({ hasText: text }),
      ).toBeVisible();
    }
    const multi = await ask(
      "cross",
      "请查一下我最近的所有私聊，紫藤项目采购多少个展示架，物流取件码是什么？",
    );
    expect
      .soft(multi.trace)
      .toEqual(
        expect.arrayContaining(["find_conversations", "search_messages"]),
      );
    expect.soft(multi.content).toMatch(/47|四十七/);
    expect.soft(multi.content).toContain("ZT8516");
    expect
      .soft(
        multi.actions.filter(
          (x: { type: string; requiresConfirmation?: boolean }) =>
            x.requiresConfirmation,
        ),
      )
      .toHaveLength(0);
    expect
      .soft(multi.trace.filter((name: string) => name === "search_messages"))
      .toHaveLength(1);
    const second = await ask(
      "batch-paraphrase",
      "汇总所有私聊里的紫藤项目，列出取件码和展示架数量。",
    );
    expect
      .soft(second.trace.filter((name: string) => name === "search_messages"))
      .toHaveLength(1);
    expect.soft(second.content).toMatch(/47|四十七/);
    expect.soft(second.content).toContain("ZT8516");
    const scoped = await ask(
      "scope",
      "只看当前聊天，紫藤项目的物流取件码是什么？",
      room,
    );
    expect.soft(scoped.content).not.toContain("ZT8516");
    expect.soft(scoped.trace).not.toContain("find_conversations");
    expect.soft(scoped.trace).not.toContain("search_messages");
    const draft = await ask(
      "draft",
      "帮我回复对方，正文严格使用：明天上午核对库存",
      room,
    );
    const preview = draft.actions.find(
      (x: { type: string; requiresConfirmation?: boolean }) =>
        x.type === "send_message",
    );
    expect.soft(preview).toMatchObject({
      requiresConfirmation: true,
      payload: { room, content: "明天上午核对库存" },
    });
    expect.soft(draft.metadata).toBe(false);
    const free = await ask(
      "compose",
      "请帮我给对方起草一条简短的中文回复，礼貌确认展示架的采购数量，不要真的发送。",
      room,
    );
    const freePreview = free.actions.find(
      (x: { type: string; requiresConfirmation?: boolean }) =>
        x.type === "send_message",
    );
    expect.soft(freePreview?.payload.content).toMatch(/47|四十七/);
    expect
      .soft(freePreview?.payload.content)
      .not.toMatch(/The user|I need to|Let me/i);
    expect.soft(free.metadata).toBe(false);
    expect.soft(free.content).not.toMatch(/The user|I need to|Let me/i);
    const pending = await ask(
      "tasks",
      "我有哪些还没有完成的个人待办？只查询，不要新增。",
    );
    expect.soft(pending.metadata).toBe(false);
    expect.soft(pending.trace).not.toContain("extract_todos");
    expect.soft(pending.trace).toContain("search_tasks");
    expect
      .soft(
        pending.actions.filter(
          (x: { type: string; requiresConfirmation?: boolean }) =>
            x.requiresConfirmation,
        ),
      )
      .toHaveLength(0);
    await page.locator('[id="chatList_' + room + '"]').click();
    await page
      .locator("input[type=file]")
      .last()
      .setInputFiles({
        name: "delivery.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("到货验收编号为 CX-89214。"),
      });
    await expect(
      page.getByRole("button", { name: "下载文件 delivery.txt", exact: true }),
    ).toBeVisible({ timeout: 15000 });
    const file = await ask(
      "file",
      "请读取当前聊天中的文件 delivery.txt，告诉我到货验收编号。",
      room,
    );
    expect.soft(file.metadata).toBe(false);
    expect.soft(file.trace).toContain("read_attachment");
    expect.soft(file.content).toContain("CX-89214");
    const createTask = await ask(
      "create",
      "帮我创建一条个人待办：周五确认紫藤展架。",
    );
    const proposal = createTask.actions.find(
      (x: { type: string; requiresConfirmation?: boolean }) =>
        x.type === "create_tasks",
    );
    expect.soft(proposal?.requiresConfirmation).toBe(true);
    expect.soft(proposal?.payload.todos[0]?.title).toContain("紫藤");
    const tasks = await (await api.get("assistant/tasks", { headers })).json();
    expect.soft(tasks.data.tasks).toHaveLength(0);
    const history = '紫藤单据号为 AA7714\n'+'资料已归档。\n'.repeat(1800)+'最新备注为 春桃。';
    const long=await ask('long-history','紫藤单据号和最新备注是什么？只根据我提供的前文回答。',undefined,history);
    expect.soft(long.content).toContain('AA7714');
    expect.soft(long.content).toContain('春桃');
    const plain = await ask(
      "independent",
      "独立提问，不要读取聊天记录，只回答 17 加 18 的结果。",
    );
    expect.soft(plain.content).toContain("35");
    expect.soft(plain.trace).toEqual([]);
    await expect(
      page.locator("[data-message-id]").filter({ hasText: "明天上午核对库存" }),
    ).toHaveCount(0);
  } finally {
    finishCase();
    const report = {
      model:process.env.AI_MODEL||process.env.DEEPSEEK_MODEL||'qwen4-max',
      passRate:metrics.length?metrics.filter(m=>m.passed).length/metrics.length:0,
      total: metrics.length,
      passed: metrics.filter((m) => m.passed).length,
      metrics,
    };
    const reportPath=test.info().outputPath('agent-eval.json');
    await (await import('node:fs/promises')).writeFile(reportPath,JSON.stringify(report,null,2));
    console.log("[eval]", JSON.stringify(report));
    await test
      .info()
      .attach("agent-eval.json", {
        path:reportPath,
        contentType: "application/json",
      });
    await api.dispose();
  }
});

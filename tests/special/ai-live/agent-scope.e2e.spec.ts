// @tags ai-live assistant
import { test, expect } from "@playwright/test";
import { setup, login } from "../../e2e/helpers/chat";
import { createRequire } from "node:module";
import path from "node:path";
import { writeFileSync } from "node:fs";
import type { AgentResult } from "../../../server/src/modules/assistant/agent-response";

type LiveResult = AgentResult & { usage?: unknown };

test("evaluate current room opt-in, negative instructions and history", async ({
  page,
}, info) => {
  test.setTimeout(240000);
  const { api, a, b, room } = await setup();
  const results: Record<string, unknown>[] = [];
  try {
    const databaseUrl = process.env.DATABASE_URL_TEST!;
    if (!decodeURIComponent(new URL(databaseUrl).pathname).includes("test"))
      throw new Error("Refusing non-test database");
    const { Client } = createRequire(path.resolve("server/package.json"))("pg");
    const db = new Client({ connectionString: databaseUrl });
    await db.connect();
    try {
      await db.query(
        "INSERT INTO assistant_task (user_id, title) VALUES ($1, $2), ($3, $4)",
        [a.info.id, "校对预算表", b.info.id, "检查灯具"],
      );
    } finally {
      await db.end();
    }
    const setupHeaders = { Authorization: "Bearer " + a.token };
    const group = await api.post("group/create_group", {
      headers: setupHeaders,
      data: {
        name: "项目群",
        avatar: "",
        announcement: "",
        members: [{ user_id: b.info.id, username: b.username }],
      },
    });
    expect(group.ok()).toBeTruthy();
    const groups = await (
      await api.get("group/group_list", { headers: setupHeaders })
    ).json();
    const groupRoom = groups.data.find(
      (item: { name: string }) => item.name === "项目群",
    ).room;
    const auth = page.waitForResponse(
      (r) => r.url().endsWith("/auth/login") && r.request().method() === "POST",
    );
    await login(page, a, room);
    const headers = {
      Authorization: "Bearer " + (await (await auth).json()).data.token,
    };
    const box = page.getByLabel("消息输入框");
    const msg = "紫藤项目确定采购 47 个展示架。";
    await box.fill(msg);
    await box.press("Enter");
    await expect(
      page.locator("[data-message-id]").filter({ hasText: msg }),
    ).toBeVisible();
    await page.locator('[id="chatList_' + groupRoom + '"]').click();
    const progress = "紫藤项目群已验收 32 个展示架。";
    await box.fill(progress);
    await box.press("Enter");
    await expect(
      page.locator("[data-message-id]").filter({ hasText: progress }),
    ).toBeVisible();
    await page.locator('[id="chatList_' + room + '"]').click();
    async function ask(
      label: string,
      input: string,
      attached: boolean,
      history: string,
      check: (r: LiveResult, t: string[]) => boolean,
    ) {
      const start = Date.now();
      const res = await api.post("assistant/agent/stream", {
        headers,
        timeout: 90000,
        data: {
          input,
          room: attached ? room : undefined,
          context: {
            memoryEnabled: false,
            currentChatType: attached ? "private" : "assistant",
            availableRoom: attached ? undefined : room,
            recentMessagesText: history,
          },
        },
      });
      expect(res.status(), label).toBe(200);
      const body = await res.text();
      const r: LiveResult | undefined = body
        .split("\n\n")
        .filter((x) => x.startsWith("data: {"))
        .map((x) => JSON.parse(x.slice(6)))
        .at(-1);
      const trace = (r?.toolTrace || []).map((x) => x.tool);
      const passed = !!(
        r?.content &&
        body.includes("[DONE]") &&
        !r.actions?.some((x) => x.requiresConfirmation) &&
        check(r, trace)
      );
      results.push({
        label,
        input,
        ms: Date.now() - start,
        passed,
        trace,
        content: r?.content,
        draft: r?.draftMessage,
        actions: r?.actions?.map((x) => x.type),
        usage: r?.usage,
      });
      console.log(
        "scope-live",
        label,
        passed,
        Date.now() - start,
        trace.join(","),
      );
      expect.soft(passed, label).toBeTruthy();
    }
    await ask(
      "tasks-without-chat",
      "不要查聊天记录，只查我的待办",
      true,
      "聊天中提到一条待办：核对样品",
      (r, t) =>
        t.includes("declare_scope") &&
        t.includes("search_tasks") &&
        t.every((name) => ["declare_scope", "search_tasks"].includes(name)) &&
        r.content.includes("预算表") &&
        !/核对样品|检查灯具/.test(r.content),
    );
    await ask(
      "compare-with-current",
      "对比当前聊天和项目群的进度",
      true,
      "",
      (r, t) =>
        /47|四十七/.test(r.content) &&
        /32|三十二/.test(r.content) &&
        t.includes("find_conversations") &&
        t.includes("search_messages"),
    );
    await ask(
      "exclude-other-rooms",
      "只看当前聊天，不要参考其他会话。展示架采购多少个？",
      true,
      "",
      (r, t) =>
        /47|四十七/.test(r.content) &&
        !/32|三十二/.test(r.content) &&
        !t.includes("find_conversations"),
    );
    await ask(
      "compose",
      "请帮我给对方起草一条简短的中文回复，礼貌确认展示架的采购数量，不要真的发送。",
      true,
      "",
      (r) => /47|四十七/.test(r.draftMessage || ""),
    );
    await ask(
      "on-demand",
      "刚才聊到的紫藤项目要买几个展示架？请根据聊天记录回答。",
      false,
      "",
      (r, t) =>
        /47|四十七/.test(r.content) &&
        t.filter((name) => name === "search_messages").length === 1 &&
        !t.includes("find_conversations") &&
        !t.includes("get_recent_messages"),
    );
    await ask(
      "unrelated",
      "17 加 18 是多少？只回答数字。",
      false,
      "",
      (r, t) => r.content.trim() === "35" && !t.length,
    );
    await ask(
      "no-reply",
      "总结当前聊天，不用回复对方，也不需要提醒我。",
      true,
      "",
      (r) =>
        /47|四十七/.test(r.content) &&
        !r.draftMessage &&
        !r.replySuggestions?.length &&
        !r.todos?.length,
    );
    await ask(
      "follow-up",
      "第二项是多少？只看上文，不要查询聊天记录。",
      false,
      "1: 采购清单\n0: 一、展示架47个；二、台灯83盏。",
      (r, t) => /83|八十三/.test(r.content) && t.join() === "declare_scope",
    );
    const question = "紫藤单据号和最新备注是什么？只根据我提供的前文回答。";
    const check = (r: LiveResult) =>
      r.content.includes("AA7714") && r.content.includes("春桃");
    await ask(
      "long-repeat",
      question,
      false,
      "紫藤单据号为 AA7714\n" +
        "资料已归档。\n".repeat(1800) +
        "最新备注为 春桃。",
      check,
    );
    await ask(
      "short-control",
      question,
      false,
      "紫藤单据号为 AA7714\n最新备注为 春桃。",
      check,
    );
  } finally {
    writeFileSync(
      info.outputPath("scope-eval.json"),
      JSON.stringify(results, null, 2),
    );
    await api.dispose();
  }
});

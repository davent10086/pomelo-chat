// @tags regression chat
import { setup, login } from './helpers/chat';
import { expect, test } from '@playwright/test';

test('web login, responsive conversations, message actions and navigation', async ({ page }) => {
  const info = { id: 1, username: 'web_user', name: '小柚', avatar: '' };
  const base = { avatar: '', updated_at: new Date(), type: 'text', lastMessage: '下午见' };
  const chats = [
    { ...base, room: 'direct', receiver_id: 2, receiver_username: 'alice', name: '小雨', unreadCount: 0 },
    { ...base, room: 'group', receiver_id: 3, name: '设计组', unreadCount: 2 },
  ];
  const sent: string[] = [];
  await page.routeWebSocket(/\/api\/chat\/v1\//, socket => {
    if (!socket.url().includes('connect_chat')) return;
    socket.send(JSON.stringify({ name: 'history', hasMore: false, messages: [
      { id: 1, room_seq: 1, sender_id: 2, type: 'text', content: '你好呀', created_at: new Date(), room: 'direct' },
    ] }));
    socket.onMessage(data => {
      const msg = JSON.parse(String(data));
      if (!msg.clientMsgId) return;
      sent.push(msg.content);
      socket.send(JSON.stringify({ name: 'ack', id: 2, room_seq: 2, client_msg_id: msg.clientMsgId }));
    });
  });
  await page.route('**/api/chat/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    const data = path.endsWith('/login') ? { token: 'web-test', info }
      : path.endsWith('/chat_list') ? chats
      : path.endsWith('/search') ? { messages: [], hasMore: false } : [];
    return route.fulfill({ json: { code: 200, data } });
  });

  await page.goto('/web');
  await page.getByPlaceholder('请输入用户名').fill(info.username);
  await page.getByPlaceholder('请输入密码').fill('Browser123!');
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\/web$/);
  const direct = page.locator('#chatList_direct');
  await expect(direct).toBeVisible();
  const splitter = page.getByRole('separator', { name: '会话栏宽度' });
  await splitter.press('ArrowLeft');
  await expect(splitter).toHaveAttribute('aria-valuenow', '354');
  await splitter.press('ArrowRight');
  await expect(splitter).toHaveAttribute('aria-valuenow', '364');
  await page.getByRole('button', { name: /未读/ }).first().click();
  await expect(direct).toHaveCount(0);
  await expect(page.locator('#chatList_group')).toBeVisible();
  await page.getByText('全部', { exact: true }).click();
  const search = page.getByPlaceholder('搜索会话、账号或最新消息');
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await search.fill('alice');
  await expect(page.locator('#chatList_group')).toHaveCount(0);
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await direct.click({ button: 'right' });
  await page.getByText('整理到文件夹').click();
  await page.getByPlaceholder('输入文件夹名称').fill('工作');
  await page.getByRole('button', { name: /保\s*存/ }).click();
  await page.getByText('工作', { exact: true }).click();
  await expect(page.locator('#chatList_group')).toHaveCount(0);
  await page.getByText('全部', { exact: true }).click();
  await direct.click();
  await page.locator('[data-message-id="1"]').click({ button: 'right' });
  await page.getByText('引用回复').click();
  const input = page.getByLabel('消息输入框');
  await expect(input).toHaveValue(/你好呀/);
  await input.fill('收到');
  await page.getByRole('button', { name: '发送', exact: true }).click();
  await expect.poll(() => sent).toEqual(['收到']);
  await expect(page.locator('[data-message-id="2"]')).toContainText('收到');
  await input.fill('未发出的草稿');
  await page.locator('#chatList_group').click();
  await expect(direct).toContainText('[草稿] 未发出的草稿');
  await direct.click();
  await expect(input).toHaveValue('未发出的草稿');
  await input.clear();
  await page.getByLabel('会话详情').click();
  await expect(page.getByText('共享附件')).toBeVisible();
  const tools = page.getByLabel('会话工具');
  const turns: Array<{room?: string; context: { recentMessagesText: string }}> = [];
  const writes: string[] = [];
  await page.route('**/assistant/agent/stream', route => {
    const body = route.request().postDataJSON();
    turns.push(body);
    const result = body.input.includes('几个回复') ? {content:'请选择回复',replySuggestions:['收到','明天见']} :
      body.input.includes('完成待办') ? {content:'已找到要变更的待办',actions:[{
        type:'change_task',confirmationId:'edit-1',requiresConfirmation:true,
        payload:{operation:'complete',before:{id:1,title:'确认交付',status:'open'},after:{id:1,title:'确认交付',status:'completed'}}
      }]} : { content: '已整理建议', actions: body.input.includes('回复对方') ? [{
      type: 'send_message', confirmationId: 'message-1', requiresConfirmation: true,
      payload: { room: 'direct', chatType: 'private', content: '明天见' }
    }] : body.room ? [{
      type: 'create_tasks', confirmationId: 'task-1', requiresConfirmation: true,
      payload: { todos: [{ title: '确认交付日期' }] }
    }] : [] };
    return route.fulfill({ contentType: 'text/event-stream', body: 'event: result\ndata: ' + JSON.stringify(result) + '\n\n' });
  });
  await page.route('**/assistant/actions/confirm', route => {
    const { confirmationId } = route.request().postDataJSON();
    writes.push(confirmationId);
    return route.fulfill({ json: { code: 200, data: { confirmationId, status: 'completed', type: 'create_tasks' } } });
  });
  await tools.getByText('柚子助手', { exact: true }).click();
  const prompt = tools.getByLabel('向 AI 助手提问');
  await expect(prompt).toBeVisible();
  await expect(tools.getByRole('checkbox')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('workspace.png'), animations: 'disabled' });
  await prompt.fill('整理当前聊天里的待办');
  await prompt.press('Enter');
  await expect(tools.getByText('确认交付日期')).toBeVisible();
  expect(turns[0].room).toBe('direct');
  expect(writes).toEqual([]);
  await prompt.fill('确认保存');
  await prompt.press('Enter');
  await expect(tools.getByText('已完成')).toBeVisible();
  expect(writes).toEqual(['task-1']);
  await prompt.fill('讲一个故事');
  await prompt.press('Enter');
  await expect.poll(() => turns.length).toBe(2);
  expect(turns[1].room).toBeUndefined();
  expect(turns[1].context.recentMessagesText).toBe('');
  await expect(tools.getByLabel('发送提问')).toBeVisible();
  await prompt.fill('帮我回复对方，明天见');
  await prompt.press('Enter');
  await expect(tools.getByLabel('发送预览')).toContainText('明天见');
  await prompt.fill('确认保存');
  await prompt.press('Enter');
  await expect(tools.getByText('请核对对应的操作预览')).toBeVisible();
  expect(writes).toEqual(['task-1']);
  await prompt.fill('确认发送');
  await prompt.press('Enter');
  await expect(tools.getByLabel('发送预览')).toContainText('已完成');
  await prompt.fill('确认发送');
  await prompt.press('Enter');
  await expect(tools.getByText('请核对对应的操作预览')).toBeVisible();
  expect(writes).toEqual(['task-1', 'message-1']);
  const reviews: Array<{room: string; extraRooms: {room: string}[]; range: {preset:string}}> = [];
  await page.route('**/assistant/agent/review', route => {
    const body = route.request().postDataJSON();
    reviews.push(body);
    return route.fulfill({ json: { code: 200, data: {
      room: body.room, coverage: { since: '2026-12-01', until: '2026-12-07', analyzedMessages: 9 },
      topics: [], questions: [], actions: [], decisions: [],
      answer: [{ text: '设计已定稿' + reviews.length, sources: [{room:'group', id:8}] }]
    } } });
  });
  await prompt.fill('为我总结最近的聊天');
  await expect(tools.getByText('最近会话', {exact:true})).toBeVisible();
  await prompt.press('Enter');
  await expect(tools.getByText(/设计已定稿1 〔设计组〕/)).toBeVisible();
  expect(reviews[0]).toMatchObject({room:'direct',extraRooms:[{room:'group'}],range:{preset:'week'}});
  await prompt.fill('那昨天呢？');
  await prompt.press('Enter');
  await expect(tools.getByText(/设计已定稿2/)).toBeVisible();
  expect(reviews[1]).toMatchObject({room:'direct',extraRooms:[{room:'group'}],range:{preset:'custom'}});
  await prompt.fill('总结今天和设计组的聊天');
  await prompt.press('Enter');
  await expect(tools.getByText(/设计已定稿3/)).toBeVisible();
  expect(reviews[2]).toMatchObject({room:'group',extraRooms:[],range:{preset:'today'}});
  await prompt.fill('总结和不存在的人的聊天');
  await prompt.press('Enter');
  await expect(tools.getByText('没有找到“不存在的人”',{exact:false})).toBeVisible();
  expect(reviews).toHaveLength(3);
  expect(turns).toHaveLength(3);
  const previews:unknown[]=[];
  await page.route('**/assistant/actions/message-draft',route=>{
    const payload=route.request().postDataJSON();
    previews.push(payload);
    return route.fulfill({json:{code:200,data:{action:{type:'send_message',requiresConfirmation:true,
      confirmationId:'ordinal-1',payload:{...payload,receiverId:2,name:'小雨'}}}}});
  });
  await prompt.fill('根据当前聊天给我几个回复建议');
  await prompt.press('Enter');
  await expect(tools.getByRole('button',{name:/收到.*填入草稿/})).toBeVisible();
  await prompt.fill('就用第二条');
  await prompt.press('Enter');
  await expect(tools.getByText(/已选中第2条/)).toBeVisible();
  expect(previews).toHaveLength(0);
  await prompt.fill('把刚才那个发给他');
  await prompt.press('Enter');
  await expect(tools.getByLabel('发送预览').last()).toContainText('明天见');
  await expect.poll(()=>previews.length).toBe(1);
  expect(previews).toEqual([{room:'direct',chatType:'private',content:'明天见'}]);
  expect(writes).toEqual(['task-1','message-1']);
  await prompt.fill('完成待办“确认交付”');
  await prompt.press('Enter');
  await expect(tools.getByLabel('待办预览').last()).toContainText('改为');
  await prompt.fill('确认修改');
  await prompt.press('Enter');
  await expect.poll(()=>writes).toEqual(['task-1','message-1','edit-1']);
  await prompt.fill('把刚才第二条发给他');
  await prompt.press('Enter');
  await expect(tools.getByText('请告诉我收件人的名字或群名。')).toBeVisible();
  expect(previews).toHaveLength(1);
  await tools.getByRole('button', { name: '帮我跟上' }).click();
  await expect(tools.getByText('开始回顾')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('web-panel.png'), animations: 'disabled' });
  await tools.getByText('搜索', { exact: true }).first().click();
  await expect(tools.getByLabel('聊天记录关键词')).toBeVisible();
  await tools.getByText('资料', { exact: true }).click();
  await page.getByLabel('关闭会话详情').click();
  await expect(page.getByText('共享附件')).toBeHidden();
  await page.getByLabel('主菜单').click();
  await page.getByText(/聊天背景 ·/).click();
  await page.getByText('渐变', { exact: true }).click();
  await expect(page.locator('.pomeloWeb')).toHaveAttribute('data-wall', '渐变');
  await page.getByLabel('主菜单').click();
  await page.getByText(/外观 ·/).click();
  await page.getByText('深色', { exact: true }).click();
  await expect(page.locator('.pomeloWeb')).toHaveAttribute('data-dark', 'true');
  await page.setViewportSize({ width: 375, height: 740 });
  await expect(direct).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('web-mobile.png'), animations: 'disabled' });
  await page.getByLabel('会话列表', { exact: true }).click();
  await expect(direct).toBeVisible();
  await page.locator('#chatList_ai_1').click();
  await page.getByText('帮我整理今天的待办').click();
  await expect(input).toHaveValue('帮我整理今天的待办');
  await page.getByLabel('会话列表', { exact: true }).click();
  await page.getByLabel('主菜单').click();
  await expect(page.getByText('返回经典版')).toHaveCount(0);
  await page.getByText('通讯录', { exact: true }).click();
  await page.getByLabel('返回聊天').click();
  await expect(page.getByLabel('主菜单')).toBeVisible();
  await page.goto('/classic');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByLabel('主菜单')).toBeVisible();
});

test('web sends and reloads private messages through the chat server', async ({ page }) => {
  const { api, a, room, create } = await setup();
  try {
    await login(page, a);
    await expect(page.getByLabel('主菜单')).toBeVisible();
    const direct = page.locator(`[id="chatList_${room}"]`);
    await direct.click();
    const input = page.getByLabel('消息输入框');
    await input.fill('网页端消息回归');
    await input.press('Enter');
    const delivered = page.locator('[data-message-id]').filter({ hasText: '网页端消息回归' });
    await expect(delivered).toHaveCount(1);
    await expect(delivered.getByRole('status')).toHaveAccessibleName(/已发送|对方已读/);
    const outsider = await create(3);
    const foreign = await api.get('message/search', {
      params: { scope: 'all', query: '网页端消息回归' }, headers: { Authorization: 'Bearer ' + outsider.token }
    });
    expect((await foreign.json()).data.messages).toEqual([]);
    await page.reload();
    const filter = page.getByPlaceholder('搜索会话、账号或最新消息');
    await filter.fill('网页端消息回归');
    await filter.press('Enter');
    await page.getByLabel('全局搜索结果').getByRole('button').filter({ hasText: '网页端消息回归' }).click();
    await expect(page.getByText('返回最新消息')).toBeVisible();
    await page.getByText('返回最新消息').click();
    await direct.click();
    await expect(delivered).toHaveCount(1);
  } finally {
    await api.dispose();
  }
});

test('large conversation lists render a bounded window and reach the last row', async ({ page }) => {
  const chats = Array.from({ length: 1000 }, (_, index) => ({
    room: 'sample_' + index, receiver_id: index + 2, receiver_username: 'sample_' + index,
    name: '联系人' + index, avatar: '', updated_at: new Date(), unreadCount: 0, type: 'text', lastMessage: '下午见'
  }));
  await page.routeWebSocket(/\/api\/chat\/v1\//, () => {});
  await page.route('**/api/chat/v1/**', route => {
    const path = new URL(route.request().url()).pathname;
    const data = path.endsWith('/login') ? { token: 'list-test', info: { id: 1, username: 'list_user', name: '小柚' } }
      : path.endsWith('/chat_list') ? chats : [];
    return route.fulfill({ json: { code: 200, data } });
  });
  await login(page, { username: 'list_user', password: 'Browser123!' });
  const rows = page.locator('[id^="chatList_sample_"]');
  await expect(page.locator('#chatList_sample_0')).toBeVisible();
  expect(await rows.count()).toBeLessThan(40);
  await rows.first().hover();
  await page.mouse.wheel(0, 100000);
  await expect(page.locator('#chatList_sample_999')).toBeInViewport();
  expect(await rows.count()).toBeLessThan(40);
  const search = page.getByPlaceholder('搜索会话、账号或最新消息');
  await search.fill('sample_123');
  await expect(rows).toHaveCount(1);
  await search.press('Escape');
  await expect(page.locator('#chatList_sample_0')).toBeInViewport();
});

const test = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
const { runLangChainAgent } = serverRequire('./src/modules/assistant/agent');
const { externalMcpManager } = serverRequire('./src/modules/assistant/adapters/external-mcp');
const model = serverRequire('./src/modules/assistant/model');
const actions = serverRequire('./src/modules/assistant/actions');
const repository = serverRequire('./src/modules/assistant/repository');

test('follow-ups keep read tools and require a freshly verified task before proposing a change', async t => {
	const history = '用户：列出待办\n助手：1. 交周报 2. 客户回访';
	const context = { recentMessagesText: history, memoryEnabled: false };
	let change = { operation: 'edit', id: 42, due: '周五' };
	let available;
	t.mock.method(serverRequire('./src/modules/assistant/tools/tool-runtime'), 'assertToolRateLimit', async () => {});
	t.mock.method(externalMcpManager, 'buildTools', async () => []);
	t.mock.method(repository, 'listFilteredTasks', async () => [
		{ id: 42, title: '客户回访', status: 'open', due: null, assignee: null, sourceRoom: null }
	]);
	t.mock.method(actions, 'createPendingAction', async (userId, type, payload) =>
		({ type, payload, requiresConfirmation: true }));
	t.mock.method(model, 'createAssistantModel', () => ({}));
	t.mock.method(serverRequire('langchain'), 'createAgent', ({ tools, middleware }) => ({
		async streamEvents({ messages }) {
			available = tools.map(tool => tool.name);
			const request = JSON.parse(messages[0].content);
			if (tools.length && request.input !== '独立提问，解释一下这个概念') {
				assert.equal(request.context.recentMessagesText, undefined);
				const actions = request.input.startsWith('把') || request.input.startsWith('第二') ? [{ operation:'edit',quote:request.input }] : [];
				const data = JSON.parse(await tools[0].invoke({chat:'none',tasks:true,history:true,actions}));
				assert.equal(data.recentMessagesText, history);
				const active = middleware[0].wrapModelCall({tools},req=>req.tools);
				available = active.map(t=>t.name);
				assert.ok(!available.includes('search_memory'));
				await active.find(tool => tool.name === 'search_tasks').invoke({});
				await active.find(tool => tool.name === 'prepare_response')?.invoke({
					taskChange: change, requestedActions: [{ operation: 'edit', quote: request.input }]
				});
			}
			return {
				messages: [], toolCalls: [],
				output: { messages: [{ _getType: () => 'ai', content: '请确认调整日期。' }] }
			};
		}
	}));
	const ask = (input, extra = {}) =>
		runLangChainAgent(1, input, undefined, { ...context, ...extra }, undefined, undefined, () => {});
	for (const input of ['把第二条改到周五', '把第二条挪到周五', '第二项调至周五', '第二项放在周五吧']) {
		const result = await ask(input);
		assert.ok(!available.includes('read_attachment') && !available.includes('get_conversation_info'));
		assert.deepEqual(result.actions, [{ type: 'change_task', payload: change, requiresConfirmation: true }]);
	}
	for (const invalid of [{ ...change, id: 99 }, { id: 42, operation: 'delete' }, { id: 42, operation: 'complete' }]) {
		change = invalid;
		assert.deepEqual((await ask('把第二条挪到周五')).actions, []);
	}
	change = { operation: 'edit', id: 42, due: '周五' };
	assert.deepEqual((await ask('只查不改，把第二条挪到周五可以吗')).actions, []);
	assert.deepEqual((await ask('不要改到周五')).actions, []);
	const readOnly = await ask('把第二条挪到周五', { readOnly: true });
	assert.deepEqual(available, []);
	assert.deepEqual(readOnly.actions, []);
	await ask('独立提问，解释一下这个概念');
	assert.deepEqual(available, ['declare_scope','update_plan']);
});

test('real LangChain streaming loop can revise a plan and supply a draft without sending', async t => {
	const { FakeToolCallingModel } = serverRequire('langchain');
	const plan = status => ({ name: 'update_plan', id: status, args: { steps: [{ label: '起草', status }] } });
	t.mock.method(model, 'createAssistantModel', () => new FakeToolCallingModel({
		toolCalls: [
			[{name:'declare_scope',id:'declare',args:{chat:'none',outputs:['draftMessage']}}],
			[plan('planned')],
			[{ name: 'prepare_response', id: 'draft', args: { draftMessage: '周五见' } }],
			[plan('success')],
			[]
		]
	}));
	t.mock.method(externalMcpManager, 'buildTools', async () => []);
	const result = await runLangChainAgent(1, '只写草稿，不要发送', undefined,
		{ memoryEnabled: false }, undefined, undefined, () => {});
	assert.equal(result.draftMessage, '周五见');
	assert.equal(result.agentSteps.at(-1).status, 'success');
	assert.deepEqual(result.actions, []);
	assert.deepEqual(result.toolTrace.map(item => item.tool), ['declare_scope','update_plan','prepare_response','update_plan']);
});

test('suggestions stay local and only current-turn evidence can produce a confirmation', async t => {
	let response;
	t.mock.method(model, 'createAssistantModel', () => ({}));
	t.mock.method(externalMcpManager, 'buildTools', async () => []);
	t.mock.method(serverRequire('langchain'), 'createAgent', ({tools}) => ({
		invoke: async () => {
			await tools[0].invoke({chat:'none',outputs:['todos'],actions:response.requestedActions});
			return {structuredResponse:response};
		}
	}));
	const pending = t.mock.method(actions, 'createPendingAction', async (_, type, payload) =>
		({ type, payload, requiresConfirmation: true }));
	const ask = input => runLangChainAgent(1, input, undefined, {
		memoryEnabled: false, recentMessagesText: '1: 帮我建单'
	});
	response = { content: '周五回访', todos: [{title:'回访'}] };
	const summary = await ask('整理待办');
	assert.equal(summary.todos.length, 1);
	assert.deepEqual(summary.actions, []);
	response.requestedActions = [{ operation: 'create_tasks', quote: '帮我建单' }];
	assert.deepEqual((await ask('整理待办')).actions, []);
	assert.deepEqual((await ask('不要帮我建单')).actions, []);
	const created = await ask('帮我建单');
	assert.equal(created.actions[0].type, 'create_tasks');
	assert.equal(created.actions[0].requiresConfirmation, true);
	assert.equal('requestedActions' in created, false);
	assert.equal(pending.mock.callCount(), 1);
});

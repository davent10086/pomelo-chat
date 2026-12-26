// @tags assistant
const test = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
const { runLangChainAgent } = serverRequire('./src/modules/assistant/agent');
const { externalMcpManager } = serverRequire('./src/modules/assistant/adapters/external-mcp');
const model = serverRequire('./src/modules/assistant/model');
const tools = serverRequire('./src/modules/assistant/tools/pomelo-tools');
const actions = serverRequire('./src/modules/assistant/actions');

function stubAgent(t, invoke, declarations = []) {
	t.mock.method(model, 'createAssistantModel', () => ({}));
	const external = t.mock.method(externalMcpManager, 'buildTools', async () => []);
	t.mock.method(serverRequire('langchain'), 'createAgent', config => ({
		invoke: async ({ messages }) => {
			const request = JSON.parse(messages[0].content);
			const [gate] = config.middleware;
			const available = () => gate.wrapModelCall(config, req => req.tools);
			const initial = available();
			assert.deepEqual(initial.map(t=>t.name), ['declare_scope','update_plan']);
			assert.equal(request.context.recentMessagesText, undefined);
			assert.equal(request.context.availableRoom, undefined);
			assert.equal(request.room, undefined);
			assert.equal(request.memoryContext, undefined);
			const declaration = declarations.shift();
			let data = {};
			if (declaration) {
				const raw = await initial[0].invoke(declaration);
				data = raw.startsWith('{') ? JSON.parse(raw) : {error:raw};
			}
			return {structuredResponse:await invoke(available(), {...request,...data}, gate,initial[0])};
		}
	}));
	return external;
}

test('no implicit reads, parallel bypass or scope expansion', async t => {
	const reads = t.mock.method(tools,'executePomeloTool',async()=>({messages:[]}));
	const external = stubAgent(t,async (available,req,gate,declare)=>{
		assert.equal(req.context.hasOpenRoom,true);
		assert.equal(reads.mock.callCount(),0);
		const denied = () => gate.wrapToolCall({toolCall:{id:'1',name:'search_tasks'}},()=>assert.fail('read escaped'));
		assert.equal((await denied()).status,'error');
		await declare.invoke({chat:'none',tasks:true});
		assert.equal((await denied()).status,'error');
		assert.match(await declare.invoke({chat:'directory',external:true}),/不能扩大/);
		return {content:'好'};
	});
	await runLangChainAgent(1,'你好','room1',{recentMessagesText:'secret'});
	assert.equal(external.mock.callCount(),0);
	assert.equal(reads.mock.callCount(),0);
});

test('missing room, disabled memory, injected names and ambiguous targets fail closed',async t=>{
	const reads = t.mock.method(tools,'executePomeloTool',async()=>({conversations:[{name:'小林',room:'a'},{name:'小林',room:'b'}]}));
	stubAgent(t,(available,req)=>{
		assert.ok(req.error);
		assert.deepEqual(available.map(t=>t.name),['update_plan']);
		return {content:'请明确范围'};
	},[{chat:'current'},{chat:'none',memory:true},{chat:'selected',names:['别人']},{chat:'selected',names:['小林']}]);
	for(let i=0;i<4;i++)
		await runLangChainAgent(1,'查看小林的消息','ai_1',{memoryEnabled:false});
	assert.deepEqual(reads.mock.calls.map(c=>c.arguments[1].name),['find_conversations']);
});

test('task-only scope strips room information and cannot propose writes',async t=>{
	const reads = t.mock.method(tools,'executePomeloTool');
	t.mock.method(serverRequire('./src/modules/assistant/tools/tool-runtime'),'assertToolRateLimit',async()=>{});
	const tasks = t.mock.method(serverRequire('./src/modules/assistant/repository'),'listFilteredTasks',async()=>[]);
	stubAgent(t,async(available,req)=>{
		assert.deepEqual(available.map(t=>t.name),['update_plan','search_tasks']);
		assert.equal(req.recentMessagesText,'');
		assert.equal(req.context.currentReceiverId,undefined);
		await available[1].invoke({});
		assert.equal(tasks.mock.calls[0].arguments[0][0],9);
		return {content:'空',todos:[{title:'误建'}],draftMessage:'误发',replySuggestions:['回复']};
	},[{chat:'none',tasks:true}]);
	const result=await runLangChainAgent(9,'不要查聊天记录，只查我的待办','room1',{currentReceiverId:42,recentMessagesText:'资料'});
	assert.deepEqual(reads.mock.calls.map(c=>c.arguments[1].name),['search_tasks']);
	assert.deepEqual(result.actions,[]);
	assert.deepEqual(result.todos,[]);
	assert.equal(result.draftMessage,undefined);
});

test('current and named scopes reject whole batches containing an undeclared room',async t=>{
	const social=serverRequire('./src/modules/social/permissions');
	const messaging=serverRequire('./src/modules/messaging/search');
	t.mock.method(serverRequire('./src/modules/assistant/tools/tool-runtime'),'assertToolRateLimit',async()=>{});
	t.mock.method(social,'accessibleRoomType',async()=>'private');
	const original=tools.executePomeloTool;
	t.mock.method(tools,'executePomeloTool',async(ctx,call)=>call.name==='find_conversations'?
		{conversations:[{name:'项目群',room:'room2'}]}:original(ctx,call));
	const search=t.mock.method(messaging,'searchRoomMessages',async()=>({messages:[],hasMore:false}));
	stubAgent(t,async (available,req)=>{
		assert.ok(!available.some(t=>t.name==='find_conversations'));
		const tool=available.find(t=>t.name==='search_messages');
		const run=async rooms=>JSON.parse(await tool.invoke({rooms}));
		assert.equal((await run(['room1','room3'])).error.code,'TARGET_UNAVAILABLE');
		assert.equal(search.mock.callCount(),0);
		const result=await run(['room1','room2']);
		if(req.conversations.length) assert.deepEqual(result.matches,[]);
		else assert.equal(result.error.code,'TARGET_UNAVAILABLE');
		return {content:'摘要'};
	},[{chat:'current'},{chat:'selected',names:['项目群'],includeCurrent:true}]);
	for(const input of ['只看当前聊天，不要参考其他会话','对比当前聊天和项目群的进度'])
		await runLangChainAgent(1,input,undefined,{availableRoom:'room1'});
	assert.deepEqual(search.mock.calls.map(c=>c.arguments[1]),['room1','room2']);
});

test('directory scope admits only rooms returned this turn', async t => {
	const original = tools.executePomeloTool;
	t.mock.method(tools, 'executePomeloTool', async (ctx, call) => call.name === 'find_conversations'
		? { conversations: [{room:'listed'}] } : original(ctx, call));
	t.mock.method(serverRequire('./src/modules/assistant/tools/tool-runtime'), 'assertToolRateLimit', async () => {});
	t.mock.method(serverRequire('./src/modules/social/permissions'), 'accessibleRoomType', async () => 'private');
	const search = t.mock.method(serverRequire('./src/modules/messaging/search'), 'searchRoomMessages', async () => ({messages:[],hasMore:false}));
	stubAgent(t, async available => {
		const run = async room => JSON.parse(await available.find(t=>t.name==='search_messages').invoke({room}));
		assert.equal((await run('listed')).error.code,'TARGET_UNAVAILABLE');
		await available.find(t=>t.name==='find_conversations').invoke({});
		assert.equal((await run('unknown')).error.code,'TARGET_UNAVAILABLE');
		assert.deepEqual((await run('listed')).matches,[]);
		assert.equal(search.mock.callCount(),1);
		return {content:'摘要'};
	}, [{chat:'directory'}]);
	await runLangChainAgent(1,'查我最近的私聊');
});

test('only declared history is compacted and supplied',async t=>{
	const reads=t.mock.method(tools,'executePomeloTool',async()=>({}));
	stubAgent(t,(_,req)=>{
		assert.ok(req.recentMessagesText.length<=6000);
		assert.match(req.recentMessagesText,/AA7714/);
		assert.ok(req.recentMessagesText.endsWith('最新备注为 春桃。'));
		return {content:'回答'};
	},[{chat:'none',history:true}]);
	await runLangChainAgent(1,'紫藤单据号和最新备注是什么？只根据我提供的前文回答。',undefined,{
		recentMessagesText:'紫藤单据号为 AA7714\n'+'资料已归档。\n'.repeat(1800)+'最新备注为 春桃。'
	});
	assert.equal(reads.mock.callCount(),0);
});

test('model sees semantic search only when vector retrieval is enabled', t => {
	const embeddings = serverRequire('./src/modules/assistant/embeddings');
	let enabled = false;
	t.mock.method(embeddings, 'vectorsEnabled', () => enabled);
	const search = () => tools.buildPomeloChatTools({ userId: 1 }).find(tool => tool.name === 'search_messages');
	assert.equal(search().schema.shape.semantic, undefined);
	enabled = true;
	assert.ok(search().schema.shape.semantic);
});

test('only unabridged text rooms below the preload limit are marked complete', async t => {
	const message = { type: 'text', content: '正文' };
	const { RECENT_MESSAGE_LIMIT } = serverRequire('./src/modules/assistant/agent-orchestrator');
	const pages = [[message], Array(RECENT_MESSAGE_LIMIT).fill(message),
		[{ type: 'file', content: '' }], [{ type: 'text', content: '长'.repeat(11000) }]];
	t.mock.method(tools, 'executePomeloTool', async () => ({ messages: pages.shift() }));
	const complete = [];
	stubAgent(t, (_, request) => {
		complete.push(!!request.orchestratorObservations.completeRoomText);
		return { content: '回答' };
	}, Array(4).fill({chat:'current'}));
	for (let i = 0; i < 4; i++)
		await runLangChainAgent(1, '只看当前聊天', 'room1', { memoryEnabled: false });
	assert.deepEqual(complete, [true, false, false, false]);
});

test('multi-turn recall ranks only relevant owned memories and obeys opt-out', async t => {
	const calls = [];
	t.mock.method(tools, 'executePomeloTool', async (ctx, call) => {
		assert.equal(ctx.userId, 9);
		calls.push(call);
		return { memories: call.args.query ? [] : [{content:'跑步爱好'}, {content:'紫藤项目周报要简短'}] };
	});
	const contexts = [];
	stubAgent(t, (available, request) => {
		contexts.push(request.memoryContext.memories);
		if (contexts.length > 1) assert.ok(!available.some(tool => tool.name === 'search_memory'));
		return { content: '好' };
	},[{chat:'none',memory:true,history:true},{chat:'none',history:true}]);
	const context = { recentMessagesText: '9: 写紫藤项目周报\n0: 一、进度 二、预算' };
	await runLangChainAgent(9, '第二条呢？', undefined, context);
	await runLangChainAgent(9, '不要参考记忆，第二条呢？', undefined, context);
	assert.deepEqual(contexts, [[{content:'紫藤项目周报要简短'}], []]);
	assert.equal(calls.length, 2);
});

test('plans can be revised after partial results and never survive the request', async t => {
	stubAgent(t, async (available, request) => {
		if (request.input === '新问题') return {content:'新回答'};
		const plan = available.find(tool => tool.name === 'update_plan');
		const revise = steps => plan.invoke({steps});
		const first = JSON.parse(await revise([{label:'核对会话', status:'planned'}]));
		assert.deepEqual(first.pending, ['核对会话']);
		const revised = JSON.parse(await revise([{label:'核对会话', status:'error'}, {label:'澄清同名对象', status:'planned'}]));
		assert.deepEqual(revised.incomplete, ['核对会话']);
		assert.deepEqual(revised.pending, ['澄清同名对象']);
		return {content:'有重名，请指定'};
	});
	const run = input => runLangChainAgent(1, input, undefined, {memoryEnabled:false});
	const result = await run('核对小王的消息和待办');
	assert.deepEqual(result.agentSteps.slice(-2).map(step => step.status), ['error','planned']);
	assert.equal((await run('新问题')).agentSteps.length, 1);
});

test('an available room is not preloaded or exposed as a send target', async t => {
	const { normalizeAgentRequest } = serverRequire('./src/modules/assistant/agent');
	const {context} = normalizeAgentRequest(undefined, {
		availableRoom: 'private-hint', currentChatType: 'private', memoryEnabled: false
	});
	assert.equal(context.availableRoom, 'private-hint');
	assert.equal(normalizeAgentRequest(undefined, {availableRoom:'ai_1'}).context.availableRoom, undefined);
	const reads = t.mock.method(tools, 'executePomeloTool');
	const sends = t.mock.method(actions, 'createPendingAction', async () => { throw Error('unexpected write'); });
	const social = serverRequire('./src/modules/social/permissions');
	const messaging = serverRequire('./src/modules/messaging/search');
	t.mock.method(serverRequire('./src/modules/assistant/tools/tool-runtime'), 'assertToolRateLimit', async () => {});
	const access = t.mock.method(social, 'accessibleRoomType', async () => 'private');
	t.mock.method(messaging, 'searchRoomMessages', async () => ({ messages: [], hasMore: false }));
	stubAgent(t, async (available, request) => {
		assert.equal(request.room, undefined);
		assert.equal(request.context.availableRoom, undefined);
		if (request.input === '独立提问') {
			assert.deepEqual(available.map(t=>t.name), ['declare_scope','update_plan']);
			return {content:'好'};
		}
		assert.equal(request.context.hasOpenRoom, true);
		assert.equal(access.mock.callCount(), 0);
		await available.find(tool => tool.name === 'search_messages').invoke({});
		assert.deepEqual(access.mock.calls[0].arguments.slice(0,2), [1,'private-hint']);
		return {content:'收到', draftMessage:'收到', requestedActions:[{operation:'send_message',quote:request.input}]};
	},[{chat:'current',actions:[{operation:'send_message',quote:'帮我看看再发消息'}]}]);
	const result = await runLangChainAgent(1, '帮我看看再发消息', undefined, context);
	assert.deepEqual(result.actions, []);
	await runLangChainAgent(1, '独立提问', undefined, context);
	assert.deepEqual(reads.mock.calls.map(call => call.arguments[1].name), ['search_messages']);
	assert.equal(sends.mock.callCount(), 0);
});

test('maintenance batch preserves model and room scope and rejects incomplete or cancelled work', async t => {
	const { indexBatch } = serverRequire('./src/modules/messaging/indexing');
	const repository = serverRequire('./src/modules/messaging/repositories/embedding.repository');
	const row = { id: 17, content: '会议时间' };
	const reads = t.mock.method(repository, 'pendingMessages', async () => [row]);
	const writes = t.mock.method(repository, 'storeEmbedding', async () => {});
	const embed = t.mock.fn(async () => ['[1]']);
	assert.equal(await indexBatch('m', embed, 'a'), 1);
	assert.deepEqual(reads.mock.calls[0].arguments, ['m', 'a']);
	assert.deepEqual(embed.mock.calls[0].arguments[0], [row.content]);
	assert.deepEqual(writes.mock.calls[0].arguments, ['m', row, '[1]']);
	await assert.rejects(indexBatch('m', async () => [], 'a'), /Incomplete/);
	await assert.rejects(indexBatch('m', embed, 'a', AbortSignal.abort()), {name:'AbortError'});
	assert.equal(writes.mock.callCount(), 1);
});

const { serverRequire, serverRoot: testServerRoot, repoRoot: testRepoRoot } = require("../../helpers/paths.cjs");
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
serverRequire('ts-node/register/transpile-only');

process.env.DEEPSEEK_API_KEY = 'test-key';
process.env.AI_API_KEY = 'test-key';
process.env.AI_BASE_URL = 'https://model-test.invalid/compatible-mode/v1';
process.env.AI_MODEL = 'qwen-plus';
const { AIMessage, ToolMessage } = serverRequire('@langchain/core/messages');
const { parseAgentInvocation } = require("../../../server/src/modules/assistant/agent-response");
const actualMessages = parseAgentInvocation({ messages: [
	new AIMessage('真实消息类型'),
	new ToolMessage({ content: '工具结果', tool_call_id: 'test-call', name: 'test-tool' })
] }).messages;
assert.deepEqual(actualMessages.map(message => message._getType()), ['ai', 'tool']);
assert.deepEqual(actualMessages.map(message => message.content), ['真实消息类型', '工具结果']);
const modelConfigs = [];
let externalToolLoads = 0;
let actionProposals = 0;
let memoryReads = 0;
const memoryQueries = [];
const modelOptions = [];
let textOnly = false;
let metadataExtractions = 0;
const suggested = { content: '文本总结', todos: [{ title: '不要保存这个待办' }], replySuggestions: ['建议回复'], memorySuggestion: { content: '不要保存这个记忆' } };

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
	if (request === 'langchain') return {
		createMiddleware: config => config,
		tool: (invoke, config) => ({ ...config, invoke }),
		createAgent: config => { modelConfigs.push(config); return ({
			invoke: async () => ({ structuredResponse: suggested }),
			streamEvents: async ({ messages }) => {
				if (JSON.parse(messages[0].content).input === '准备消息草稿并打招呼') {
					await config.tools.find(t=>t.name==='declare_scope').invoke({chat:'none',outputs:['draftMessage']});
					const active = config.middleware[0].wrapModelCall(config, req=>req.tools);
					await active.find(t => t.name === 'prepare_response').invoke({ draftMessage: '你好' });
				}
				return ({
				messages: (async function* () {
					yield { text: (async function* () { yield '你好'; yield '，世界'; })() };
					yield { text: (async function* () { yield '最终答案'; })() };
				})(),
				toolCalls: (async function* () {
					yield { name: 'get_recent_messages', callId: 'call-1', status: Promise.resolve('finished'), output: Promise.resolve({ messages: [] }) };
				})(),
				output: Promise.resolve({ messages: [new AIMessage('最终答案')] })
			}); }
		}); }
	};
	if (request === '@langchain/openai') return {
		ChatOpenAI: class {
			constructor(options) { modelOptions.push(options); }
			withStructuredOutput() { metadataExtractions++; return { invoke: async () => textOnly ? suggested : ({ todos: [], replySuggestions: [] }) }; }
		}
	};
	return originalLoad.call(this, request, parent, isMain);
};

const orchestrator = require("../../../server/src/modules/assistant/agent-orchestrator");
orchestrator.runAgentOrchestrator = async () => ({
	preToolTrace: [], observations: {}, intent: 'chat', agentTrace: ['coordinator_agent'], agentSteps: []
});
const external = require("../../../server/src/modules/assistant/adapters/external-mcp");
external.externalMcpManager.buildTools = async () => { externalToolLoads++; return []; };
const actions = require("../../../server/src/modules/assistant/actions");
actions.createPendingAction = async () => { actionProposals++; throw new Error('unexpected proposal'); };
const tools = require("../../../server/src/modules/assistant/tools/pomelo-tools");
tools.executePomeloTool = async (_context, call) => { memoryReads++; memoryQueries.push(call.args.query); return { memories: [] }; };
const { better_chat } = require("../../../server/src/infrastructure/redis");
better_chat.eval = async () => 1;
const { agentStream } = require("../../../server/src/modules/assistant/agent-http");

const response = new EventEmitter();
const chunks = [];
response.setHeader = () => response;
response.flushHeaders = () => {};
response.write = chunk => { chunks.push(chunk); return true; };
response.end = () => { response.writableEnded = true; };

agentStream({ user: { id: 1 }, body: { input: '准备消息草稿并打招呼', context: { memoryEnabled: false } } }, response)
	.then(async () => {
		const output = chunks.join('');
		assert.match(output, /event: delta\ndata: \{"delta":"你好","reset":false\}/);
		assert.match(output, /event: delta\ndata: \{"delta":"，世界","reset":false\}/);
		assert.match(output, /event: delta\ndata: \{"delta":"最终答案","reset":true\}/);
		assert.match(output, /"type":"tool_started","agent":"main_agent","tool":"get_recent_messages"/);
		assert.match(output, /"type":"tool_completed","agent":"main_agent","tool":"get_recent_messages","status":"success"/);
		assert.ok(output.indexOf('event: delta') < output.indexOf('"content":"最终答案"'));
		assert.match(output, /data: \[DONE\]/);
		assert.equal(response.writableEnded, true);
		assert.equal(metadataExtractions, 0, 'streaming uses the model tool without a second extraction');
		assert.match(output, /"draftMessage":"你好"/);
		textOnly = true;
		const { agentChat } = require("../../../server/src/modules/assistant/agent-application");
		const result = await agentChat({ id: 1 }, { input: '总结', context: { readOnly: true } });
		assert.equal(result.data.content, '文本总结');
		assert.deepEqual(result.data.replySuggestions, ['建议回复']);
		assert.deepEqual(result.data.actions, []);
		const readonlyResponse = new EventEmitter();
		const readonlyChunks = [];
		readonlyResponse.setHeader = () => {};
		readonlyResponse.flushHeaders = () => {};
		readonlyResponse.write = chunk => readonlyChunks.push(chunk);
		readonlyResponse.end = () => { readonlyResponse.writableEnded = true; };
		await agentStream({ user: { id: 1 }, body: { input: '总结', context: { readOnly: true } } }, readonlyResponse);
		assert.match(readonlyChunks.join(''), /"actions":\[\]/);
		assert.match(readonlyChunks.join(''), /data: \[DONE\]/);
		assert.deepEqual(modelConfigs.slice(1).map(config => config.tools), [[], []]);
		assert.equal(externalToolLoads, 0);
		assert.equal(actionProposals, 0);
		assert.equal(memoryReads, 0);
		assert.equal(metadataExtractions, 0, 'read-only streaming makes no extra metadata request');
		assert.equal(modelOptions[0].temperature, 0.3);
        assert.equal(modelOptions[0].model, 'qwen-plus');
        assert.equal(modelOptions[0].apiKey, 'test-key');
        assert.equal(modelOptions[0].configuration.baseURL, 'https://model-test.invalid/compatible-mode/v1');
        assert.equal(modelOptions[0].maxRetries, 1);
        const { createAssistantModel } = require("../../../server/src/modules/assistant/model");
        createAssistantModel({ temperature: 0 });
        assert.equal(modelOptions.at(-1).temperature, 0);
        assert.equal(modelOptions.at(-1).maxRetries, undefined);
        assert.equal(modelOptions.at(-1).timeout, modelOptions[0].timeout);
        assert.deepEqual(modelOptions.at(-1).configuration, modelOptions[0].configuration);
        suggested.todos = []; delete suggested.memorySuggestion;
        const longReply = await agentChat({ id: 1 }, { input: 'x'.repeat(1000), context: { memoryEnabled: true } });
        assert.equal(longReply.code, 200);
        assert.equal(memoryQueries.length, 0, 'no implicit recall');
        const plain = new EventEmitter(); plain.setHeader = () => {}; plain.flushHeaders = () => {}; plain.write = () => {}; plain.end = () => { plain.writableEnded = true; };
        await agentStream({ user: { id: 1 }, body: { input: '你好', context: { memoryEnabled: false } } }, plain);
        assert.equal(metadataExtractions, 0, 'ordinary conversation must not issue a second metadata model request');
        assert.equal(modelOptions[0].maxTokens, 4096, 'every model invocation has an output budget');
        console.log('[agent-stream-test] all assertions passed');
		process.exit(0);
	})
	.catch(error => { console.error(error); process.exit(1); });

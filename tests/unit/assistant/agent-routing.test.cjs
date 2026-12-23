const { serverRequire, serverRoot: testServerRoot, repoRoot: testRepoRoot } = require("../../helpers/paths.cjs");
const assert = require('node:assert/strict');
serverRequire('ts-node/register/transpile-only');

const { classifyIntent, chooseAgents } = require("../../../server/src/modules/assistant/agent-orchestrator");
const { normalizeAgentRequest } = require("../../../server/src/modules/assistant/agent");

const agentsOf = (input, room) => chooseAgents(input, room).map(step => step.agent);

assert.equal(classifyIntent('请总结这段聊天记录'), 'context');
assert.equal(classifyIntent('请提取待办和负责人'), 'todo');
assert.equal(classifyIntent('帮我写一段回复'), 'reply');
assert.equal(classifyIntent('总结聊天并生成回复和待办'), 'mixed');
assert.equal(classifyIntent('你好'), 'chat');

assert.deepEqual(agentsOf('请提取待办和负责人'), ['coordinator_agent', 'todo_agent']);
assert.deepEqual(agentsOf('帮我写一段回复'), ['coordinator_agent', 'reply_agent']);
assert.deepEqual(agentsOf('总结聊天并生成回复和待办'), [
	'coordinator_agent',
	'chat_context_agent',
	'todo_agent',
	'reply_agent'
]);
assert.deepEqual(agentsOf('你好'), ['coordinator_agent']);
assert.ok(agentsOf('你好', 'private-room').includes('chat_context_agent'));

assert.deepEqual(agentsOf('帮我回复对方', 'private-room'), ['coordinator_agent','chat_context_agent','reply_agent']);
assert.deepEqual(agentsOf('提取待办', 'private-room'), ['coordinator_agent','chat_context_agent','todo_agent']);

const normalized = normalizeAgentRequest('room-1', {
	currentChatType: 'group',
	currentReceiverId: '42',
	recentMessagesText: 'context'
});
assert.deepEqual(normalized, {
	room: 'room-1',
	context: { currentChatType: 'group', currentReceiverId: 42, recentMessagesText: 'context', memoryEnabled: true, readOnly: false }
});
assert.deepEqual(normalizeAgentRequest('x'.repeat(129), { currentChatType: 'invalid', currentReceiverId: 'nope' }), {
	room: undefined,
	context: { currentChatType: undefined, currentReceiverId: undefined, recentMessagesText: undefined, memoryEnabled: true, readOnly: false }
});
assert.equal(normalizeAgentRequest('room-1', { memoryEnabled: false }).context.memoryEnabled, false);



assert.equal(normalizeAgentRequest(undefined, { readOnly: true }).context.readOnly, true);
assert.equal(normalizeAgentRequest(undefined, { readOnly: 'true' }).context.readOnly, false);

console.log('[agent-routing-test] all assertions passed');
process.exit(0);

const {compactHistory,compactMessages,discoveryType,excludedByIntent}=require('../../../server/src/modules/assistant/request-plan');
assert.equal(discoveryType('请查一下我最近的所有私聊，找报价'),'private');
assert.equal(discoveryType('所有群聊里，排除公司群'),undefined);
assert.equal(discoveryType('只看当前聊天'),undefined);
assert.ok(excludedByIntent('查看聊天记录').includes('read_attachment'));
assert.ok(!excludedByIntent('阅读PDF文件').includes('read_attachment'));
const history='紫藤收货标记 7700\n'+'周报\n'.repeat(4000)+'最新回复';
const compact=compactHistory(history,'紫藤');
assert.ok(compact.length<=6000 && compact.includes('7700') && compact.endsWith('最新回复'));
const recent=[{content:history},{content:'短消息'}];
assert.equal(compactMessages(recent,'紫藤'),true);
assert.ok(recent[0].content.length+recent[1].content.length<=10000);
assert.equal(recent[1].content,'短消息');

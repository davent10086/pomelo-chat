const { serverRequire, serverRoot: testServerRoot, repoRoot: testRepoRoot } = require("../../helpers/paths.cjs");
const assert = require('node:assert/strict');
serverRequire('ts-node/register/transpile-only');

const { normalizeAgentRequest } = require("../../../server/src/modules/assistant/agent");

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

const { compactHistory, compactMessages } = require('../../../server/src/modules/assistant/request-plan');
const { proposalKinds,scopeSchema } = require('../../../server/src/modules/assistant/request-intent');
const edit = [{operation:'edit',quote:'改到周五'}];
assert.deepEqual([...proposalKinds('不要删除待办，改到周五',edit,edit)],['edit']);
assert.equal(proposalKinds('不要改到周五',edit,edit).size,0);
assert.equal(proposalKinds('改到周五',edit,[{operation:'delete',quote:'改到周五'}]).size,0);
assert.equal(proposalKinds('改到周五',[],edit).size,0);
assert.equal(scopeSchema.safeParse({chat:'current',room:'injected'}).success,false);
const history='紫藤收货标记 7700\n'+'周报\n'.repeat(4000)+'最新回复';
const compact=compactHistory(history,'紫藤');
assert.ok(compact.length<=6000 && compact.includes('7700') && compact.endsWith('最新回复'));
const recent=[{content:history},{content:'短消息'}];
assert.equal(compactMessages(recent,'紫藤'),true);
assert.ok(recent[0].content.length+recent[1].content.length<=10000);
assert.equal(recent[1].content,'短消息');

console.log('[agent-routing-test] all assertions passed');

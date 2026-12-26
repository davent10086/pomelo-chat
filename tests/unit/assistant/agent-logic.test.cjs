const { serverRequire, serverRoot: testServerRoot, repoRoot: testRepoRoot } = require("../../helpers/paths.cjs");
const assert = require('node:assert/strict');
const path = require('node:path');

process.env.TS_NODE_PROJECT = path.join(testServerRoot, 'tsconfig.json');
require("../../../server/node_modules/ts-node/register/transpile-only");

const { normalizeAgentRequest } = require("../../../server/src/modules/assistant/agent");
const { validateTaskCandidateSources } = require("../../../server/src/modules/assistant/agent-response");
const { normalizeUploadMetadata } = require("../../../server/src/shared/file");
const { hasMcpIdempotencyContract } = require("../../../server/src/modules/assistant/adapters/external-mcp");

assert.deepEqual(normalizeAgentRequest('room-1', {
  currentChatType: 'group',
  currentReceiverId: '42',
  recentMessagesText: 'context'
}), {
  room: 'room-1',
  context: { currentChatType: 'group', currentReceiverId: 42, recentMessagesText: 'context', memoryEnabled: true, readOnly: false }
});

assert.equal(normalizeAgentRequest('x'.repeat(129), {
  currentChatType: 'invalid',
  currentReceiverId: 'nope'
}).room, undefined);
assert.equal(normalizeAgentRequest('room-1', { memoryEnabled: false }).context.memoryEnabled, false);

const hash = 'a'.repeat(64);
assert.deepEqual(normalizeUploadMetadata(hash, '.png'), {
  fileHash: hash,
  ext: 'png',
  suffix: 'image'
});
assert.equal(normalizeUploadMetadata('../escape', 'png'), null);
assert.equal(normalizeUploadMetadata(hash, '../png'), null);
assert.equal(hasMcpIdempotencyContract('requestId', { properties: { requestId: { type: 'string' } }, required: ['requestId'] }), true);
assert.equal(hasMcpIdempotencyContract(undefined, { properties: { requestId: { type: 'string' } }, required: ['requestId'] }), false);
assert.equal(hasMcpIdempotencyContract('requestId', { properties: { requestId: { type: 'number' } }, required: ['requestId'] }), false);
assert.equal(hasMcpIdempotencyContract('requestId', { properties: { requestId: { type: 'string' } } }), false);
assert.deepEqual(validateTaskCandidateSources(
  [{ title: '完成测试', sourceMessageIds: [12, 999, 12, '12'] }],
  [{ id: 12, content: '明天完成测试', created_at: '2026-09-27' }]
)[0].sources.map(source => source.id), [12]);

console.log('[unit-agent-logic] all assertions passed');
process.exit(0);

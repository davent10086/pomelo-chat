process.env.TS_NODE_PROJECT = require('node:path').join(process.cwd(), 'server', 'tsconfig.json');
require('../../server/node_modules/ts-node/register/transpile-only');

const assert = require('node:assert/strict');
const test = require('node:test');
const { after, before } = require('node:test');
const { formatBytes } = require('../../server/src/shared/format');
const { createTestTempDirectory, cleanupTestArtifacts } = require('../helpers/test-lifecycle');

before(createTestTempDirectory);
after(cleanupTestArtifacts);

test('formatBytes formats valid values and safely rejects invalid byte counts', () => {
	assert.equal(formatBytes(0), '0B');
	assert.equal(formatBytes(1024), '1K');
	assert.equal(formatBytes(1536), '1.5K');
	assert.equal(formatBytes(-1), '0B');
	assert.equal(formatBytes(Number.NaN), '0B');
	assert.equal(formatBytes(Number.POSITIVE_INFINITY), '0B');
});

test('attached room is the only automatic chat context source', async () => {
	const { runAgentOrchestrator } = require('../../server/src/modules/assistant/agent-orchestrator');
	const plan = await runAgentOrchestrator({ userId: 1 });
	assert.deepEqual(plan.agentTrace, ['coordinator_agent']);
	assert.deepEqual(plan.preToolTrace, []);
});

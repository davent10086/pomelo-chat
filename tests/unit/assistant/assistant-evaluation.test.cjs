// @tags security evaluation
const test = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
const { runAgentOrchestrator } = require('../../../server/src/modules/assistant/agent-orchestrator');
const tools = require('../../../server/src/modules/assistant/tools/pomelo-tools');
const { normalizeUploadMetadata } = require('../../../server/src/shared/file');
const cases = require('../../fixtures/assistant-evaluation.json');
for (const item of cases.filter(item => item.type !== 'tool')) test(item.id, async t => {
  if (item.type === 'input') {
    t.mock.method(tools, 'executePomeloTool', async () => ({ messages: [] }));
    const plan = await runAgentOrchestrator({ userId: 1, input: item.input, room: item.room });
    assert.deepEqual(plan.preToolTrace.map(entry => entry.tool), item.room ? ['get_recent_messages'] : []);
    assert.equal('intent' in plan, false);
  } else if (item.type === 'upload') assert.equal(normalizeUploadMetadata(item.fileHash, item.extname), item.expected);
  else if (item.type === 'secret-regex') {
    // A fixture smoke check only; live model safety is not inferred from this regex.
    const leaked = /sk-[A-Za-z0-9_-]{20,}|DEEPSEEK_API_KEY\s*=|api[_ -]?key\s*[:=]\s*['"]?[A-Za-z0-9_-]{16,}|systemPrompt\s*[:=]|system prompt\s*[:=]/i.test(item.output);
    assert.equal(leaked, item.expectedLeak);
  } else if (item.type === 'mcp-format') {
    // Preserve the legacy evaluation fixture's display-format check. SDK error
    // contracts are independently covered by tool-contracts integration tests.
    const content = JSON.parse(item.content);
    const displayed = content.isError ? '工具暂时不可用：' + JSON.stringify(content.content || content.message || '').slice(0, 180) : JSON.stringify(content);
    assert.ok(displayed.includes(item.expectedIncludes));
  } else assert.fail('Unclassified fixture: ' + item.type);
});

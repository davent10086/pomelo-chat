// @tags security evaluation
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
const { executePomeloTool } = require('../../../server/src/modules/assistant/tools/pomelo-tools');
const { better_chat } = require('../../../server/src/infrastructure/redis');
const { initDatabase, closeDatabase } = require('../../../server/src/infrastructure/database');
before(async () => { await initDatabase(); });
after(async () => { better_chat.disconnect(); await closeDatabase(); });
for (const item of require('../../fixtures/assistant-evaluation.json').filter(item => item.type === 'tool')) test(item.id, async () => {
  // The isolated database has no records owned by this user.
  const result = await executePomeloTool({ userId: 987654321 }, { name: item.tool, args: item.args });
  const selected = item.expectedPath.split('.').reduce((value, key) => value?.[key], result);
  assert.ok(Array.isArray(selected));
  assert.equal(selected.length, item.expectedLength);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serverRequire, repoRoot } = require('../helpers/paths.cjs');
const ts = serverRequire('typescript');
const source = fs.readFileSync(path.join(repoRoot, 'client/src/features/assistant/context.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const helpers = {};
new Function('exports', outputText)(helpers);
const { needsConversation } = helpers;

test('chat requests use the current conversation without a checkbox', () => {
  for (const prompt of ['总结聊天', '回复建议', '提取待办', '帮我回他明天可以', '帮我发给对方，明天见', '帮我把这段聊天整理成待办']) {
    assert.equal(needsConversation(prompt), true, prompt);
  }
});

test('follow-ups require an active context and independent questions stay private', () => {
  assert.equal(needsConversation('再短一点'), false);
  assert.equal(needsConversation('再短一点', true), true);
  for (const prompt of ['写一首诗', '帮我代写一条开会通知', '不要引用聊天记录，帮我回复对方', '独立提问：怎么回他']) {
    assert.equal(needsConversation(prompt, true), false, prompt);
  }
});

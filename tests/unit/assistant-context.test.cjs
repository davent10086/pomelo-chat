const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serverRequire, repoRoot } = require('../helpers/paths.cjs');
const ts = serverRequire('typescript');
test('workspace only supplies a room hint and does not classify the user input', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'client/src/features/assistant/AssistantWorkspace.tsx'), 'utf8');
  assert.match(source, /availableRoom: context\?\.room/);
  assert.doesNotMatch(source, /needsConversation/);
});

test('recipient shortcuts preserve ordinals and distinguish a new message from a forwarded draft', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'client/src/features/assistant/recipient.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const recipient = {};
  new Function('exports', 'require', outputText)(recipient, () => ({}));
  const ref = { suggestions: ['收到', '周五见'], room: 'direct' };
  assert.equal(recipient.selectSuggestion('就用第二条', ref).selected.draft, '周五见');
  assert.deepEqual(recipient.recipientIntent('把刚才第2条发给他', ref), {name:'他', index:1});
  assert.deepEqual(recipient.recipientIntent('把刚才那个发给他', ref), {name:'他', useDraft:true});
  assert.deepEqual(recipient.recipientIntent('发给小雨：明天见', ref), {name:'小雨'});
  assert.equal(recipient.recipientIntent('不要发给小雨', ref), undefined);
});

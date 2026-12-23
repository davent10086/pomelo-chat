const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serverRequire, repoRoot } = require('../helpers/paths.cjs');
const ts = serverRequire('typescript');
const source = fs.readFileSync(path.join(repoRoot, 'client/src/features/assistant/reviewScope.ts'), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
const helpers = {};
new Function('exports', outputText)(helpers);
const { planReview, selectRooms } = helpers;
const now = new Date('2026-12-31T16:05:00Z');
const plan = text => planReview(text, undefined, now);
const list = Array.from({length:7}, (_,i) => ({
  room: 'room'+i, name: i === 2 ? '小王' : i === 3 ? '项目群' : '成员'+i,
  receiver_username: i%2 ? undefined : 'user'+i, updated_at: new Date(1000*i)
}));
const pick = text => selectRooms(plan(text),list).rooms.map(item => item.room);
test('natural language narrows the review to explicit rooms or recent active conversations', () => {
  for(const text of ['为我总结最近的聊天','总结一下最近的聊天','今天有什么重要消息','今天有什么重要的消息','今天有哪些重要的消息','最近谁找过我','有没有什么事情我忘记做了','汇总最近三天的消息','总结所有聊天']) {
    assert.equal(plan(text)?.kind, 'all', text);
  }
  assert.deepEqual(pick('总结最近的聊天'),['room6','room5','room4','room3','room2']);
  assert.equal(selectRooms(plan('总结最近的聊天'), list).limited,true);
  assert.deepEqual(pick('总结最近的私聊'),['room6','room4','room2','room0']);
  assert.deepEqual(pick('总结最近的群聊'),['room5','room3','room1']);
  assert.deepEqual(pick('帮我总结一下和小王的聊天'),['room2']);
  assert.deepEqual(pick('最近项目群有什么进展'),['room3']);
  assert.deepEqual(pick('总结昨天和小王、项目群的聊天'),['room2','room3']);
  assert.deepEqual(pick('总结和@user2的聊天'),['room2']);
});
test('no widening on missing or duplicate targets, opt-outs or current chat requests', () => {
  const named = plan('总结和小王的聊天');
  assert.match(selectRooms(named,[]), /没有找到/);
  assert.match(selectRooms(named,[...list,{...list[2],room:'new'}]), /多个/);
  assert.match(selectRooms(named,[{...list[2],room:'ai_1'}]), /没有找到/);
  for(const text of ['帮我总结这段聊天','不要读取最近的聊天','独立提问：总结最近的消息','帮我回复对方','讲个故事','请总结当前聊天的重点。']) assert.equal(plan(text),undefined,text);
  assert.equal(plan('总结当前聊天最近的消息').kind,'current');
  assert.equal(plan('只看当前聊天').kind,'current');
  assert.equal(plan('总结最近60天的消息').kind,'clarify');
});
test('Shanghai calendar and follow-up preserve the selected room set', () => {
  assert.deepEqual(plan('总结最近三天的聊天').range, { preset:'custom',since:'2026-12-30',until:'2027-01-01' });
  const previous = selectRooms(plan('总结和小王的聊天'),list);
  const follow = planReview('那昨天呢？',previous,now);
  assert.equal(follow.kind, 'repeat');
  assert.deepEqual(follow.range,{preset:'custom',since:'2026-12-31',until:'2026-12-31'});
  assert.deepEqual(selectRooms(follow,[],undefined,previous).rooms,previous.rooms);
  assert.equal(planReview('其中有哪些待办',previous,now).kind,'repeat');
  assert.equal(planReview('那昨天呢？',undefined,now),undefined);
});

test('mixed tool requests work without opening a room and preserve explicit local scope',()=>{
  assert.equal(helpers.needsDiscovery('最近的聊天有哪些未读消息'),true);
  assert.equal(helpers.needsDiscovery('帮我看当前聊天的附件'),false);
  assert.equal(plan('今天有哪些消息需要处理'),undefined);
});

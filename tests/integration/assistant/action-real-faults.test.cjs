// @tags assistant regression security
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { serverRequire } = require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
const { initDatabase, closeDatabase } = require('../../../server/src/infrastructure/database');
const { Query } = require('../../../server/src/infrastructure/database-query');
const { better_chat } = require('../../../server/src/infrastructure/redis');
const repository = require('../../../server/src/modules/assistant/repository');
const { createPendingAction, confirmAction, cancelAction } = require('../../../server/src/modules/assistant/actions');

test('real MySQL and Redis recover a task after receipt failure and handle competing confirmations', async () => {
  const originalComplete = repository.completeAction;
  try {
    await initDatabase();
    const inserted = await Query('INSERT INTO user SET ?', { username: 'fault_owner', password: 'test-hash', phone: 'fault_owner' });
    const actor = { id: inserted.insertId };
    const action = await createPendingAction(actor.id, 'create_tasks', { todos: [{ title: 'fault recovery' }, { title: 'unselected' }] });
    let failOnce = true;
    repository.completeAction = async (...args) => {
      if (failOnce) { failOnce = false; throw new Error('injected receipt failure after real task insert'); }
      return originalComplete(...args);
    };
    assert.notEqual((await confirmAction(actor, { confirmationId: action.confirmationId, taskIndexes: [0] })).code, 200);
    let tasks = await Query('SELECT title FROM assistant_task WHERE confirmation_id = ?', [action.confirmationId]);
    assert.deepEqual(tasks.map(row => row.title), ['fault recovery']);
    assert.equal((await confirmAction(actor, { confirmationId: action.confirmationId, taskIndexes: [1] })).code, 200);
    tasks = await Query('SELECT title FROM assistant_task WHERE confirmation_id = ?', [action.confirmationId]);
    assert.deepEqual(tasks.map(row => row.title), ['fault recovery']);
    assert.equal((await confirmAction(actor, { confirmationId: action.confirmationId })).data.alreadyConfirmed, true);

    const evicted = await createPendingAction(actor.id, 'create_tasks', { todos: [{ title: 'cache eviction' }] });
    await better_chat.del(`assistant:pending-action:${evicted.confirmationId}`);
    const results = await Promise.all(Array.from({ length: 8 }, () => confirmAction(actor, { confirmationId: evicted.confirmationId })));
    assert.ok(results.some(result => result.code === 200));
    assert.equal((await Query('SELECT COUNT(*) AS total FROM assistant_task WHERE confirmation_id = ?', [evicted.confirmationId]))[0].total, 1);
    const race = await createPendingAction(actor.id, 'create_tasks', { todos: [{ title: 'cancel race' }] });
    await Promise.all([confirmAction(actor, { confirmationId: race.confirmationId }), cancelAction(actor, { confirmationId: race.confirmationId })]);
    const rows = await Query('SELECT status FROM assistant_action WHERE id = ?', [race.confirmationId]);
    const count = (await Query('SELECT COUNT(*) AS total FROM assistant_task WHERE confirmation_id = ?', [race.confirmationId]))[0].total;
    assert.ok(['completed', 'cancelled'].includes(rows[0].status));
    assert.equal(count, rows[0].status === 'completed' ? 1 : 0);
  } finally {
    repository.completeAction = originalComplete;
    await closeDatabase();
    better_chat.disconnect();
  }
});

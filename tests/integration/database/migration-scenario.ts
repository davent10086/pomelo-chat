import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

if (process.env.TEST_LAYER !== 'integration') throw new Error('Integration test runner required');
require('../../helpers/environment.cjs').assertTestTarget(process.env.DATABASE_URL_TEST);

import { initDatabase, closeDatabase } from '../../../server/src/infrastructure/database';
import { Query } from '../../../server/src/infrastructure/database-query';

async function run() {
  if (process.argv[2] === 'concurrent') {
    await Promise.all([initDatabase(), initDatabase()]);
    console.log('[db:migrate] concurrent completed');
    return;
  }
  assert.equal(process.argv[2], 'legacy');
  const prefix = 'migration_' + randomUUID();
  let userId: number | undefined, conversationId: number | undefined;
  try {
    const user = await Query<{ insertId: number }>('INSERT INTO \"user\" (username,password,phone) VALUES (?,?,?)', [prefix,'test-only',prefix]); userId=user.insertId;
    const conversation = await Query<{ insertId: number }>('INSERT INTO conversation (room,type,target_id,last_seq) VALUES (?,?,?,?)', [prefix,'private',userId,3]); conversationId=conversation.insertId;
    for(let seq=1;seq<=3;seq++) {
      const msg = await Query<{ insertId: number }>('INSERT INTO message (conversation_id,sender_id,receiver_id,content,room,type,media_type,room_seq) VALUES (?,?,?,?,?,?,?,?)', [conversationId,userId,userId,'legacy',prefix,'private','text',seq]);
      await Query<{ insertId: number }>('INSERT INTO message_outbox (message_id,conversation_id,attempts,claim_token,lease_until,delivered_at) VALUES (?,?,2,?,NOW() + make_interval(secs=>60),?)', [msg.insertId,conversationId,seq===1?'legacy-claim':null,seq===3?new Date():null]);
    }
    const before = await Query('SELECT message_id,attempts,claim_token,lease_until,delivered_at FROM message_outbox WHERE conversation_id=? ORDER BY message_id',[conversationId]);
    await Query('DELETE FROM schema_migrations WHERE id=?',['outbox_pending_conversation_v1']);
    await Query('ALTER TABLE message_outbox DROP COLUMN conversation_id');
    await initDatabase(); await initDatabase();
    const after = await Query('SELECT message_id,attempts,claim_token,lease_until,delivered_at FROM message_outbox WHERE conversation_id=? ORDER BY message_id',[conversationId]);
    assert.deepEqual(after,before,'migration must preserve claims, retry counts and delivery markers');
    const wrong = await Query<{ message_id: number }[]>('SELECT o.message_id FROM message_outbox o JOIN message m ON m.id=o.message_id WHERE o.conversation_id<>m.conversation_id OR o.conversation_id IS NULL');
    assert.equal(wrong.length,0);
    console.log('[db-migrations] legacy outbox backfill preserves pending, leased and delivered records');
  } finally {
    if (userId) await Query('DELETE FROM "user" WHERE id=?', [userId]);
    if (conversationId) await Query('DELETE FROM conversation WHERE id=?', [conversationId]);
  }
}
run().finally(closeDatabase).catch(error => { console.error(error); process.exitCode = 1; });

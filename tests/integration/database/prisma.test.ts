import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
if (!process.env.DATABASE_URL_TEST) throw Error('DATABASE_URL_TEST required');
process.env.NODE_ENV = 'test';
import migrationPool, { initDatabase, closeDatabase } from '../../../server/src/infrastructure/database';
import { prisma, ormQuery } from '../../../server/src/infrastructure/prisma';
import { Query, withTransaction } from '../../../server/src/infrastructure/database-query';
import * as identity from '../../../server/src/modules/identity/repository';
import * as social from '../../../server/src/modules/social/repository';
type Insert = { insertId: number };
type Created = { created_at: Date };
const prefix = 'prisma_' + randomUUID().slice(0, 16);
const userData = (name: string) => ({ username: name, password: 'test-only-hash', phone: name, name });
(async () => {
  await initDatabase();
  // Querying the generated models exercises every scalar projection against the migrated database.
  await prisma.conversation.findFirst();
  await prisma.message.findFirst();
  await prisma.message_outbox.findFirst();
  await prisma.message_recall_outbox.findFirst();
  const eventIndex = await Query<{ fieldName: string }[]>(`SELECT a.attname AS "fieldName" FROM pg_index i JOIN unnest(i.indkey) WITH ORDINALITY k(n,pos) ON true JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.n WHERE i.indexrelid='idx_message_room_event'::regclass ORDER BY k.pos`);
  assert.deepEqual(eventIndex.map(row => row.fieldName), ['room','type','event_seq']);
  const legacyClock = (await migrationPool.query<{ instant: Date }>('SELECT CURRENT_TIMESTAMP(0) AS instant')).rows[0].instant;
  const prismaClock = (await Query<{ instant: Date }[]>('SELECT CURRENT_TIMESTAMP(0) AS instant'))[0].instant;
  assert.ok(Math.abs(legacyClock.getTime() - prismaClock.getTime()) < 2000, 'Prisma must preserve existing timestamp interpretation');
  let rolledBackId: number | undefined;
  await assert.rejects(withTransaction(async query => {
    const result = await identity.insertUser<Insert>(userData(prefix + '_rollback'), query);
    rolledBackId = result.insertId;
    await social.insertDefaultFriendGroup({ user_id: rolledBackId, username: prefix, name: 'rollback' }, query);
    const raw = await query<{ id: number }[]>('SELECT pg_backend_pid() AS id');
    const model = await ormQuery<{ id: number }[]>(query, db => db.$queryRaw<{ id: number }[]>`SELECT pg_backend_pid() AS id`, () => { throw Error('Expected ORM transaction'); });
    assert.equal(raw[0].id, model[0].id, 'model and raw SQL share one connection');
    assert.equal((await query<{ id: number }[]>('SELECT id FROM "user" WHERE id=?', [rolledBackId])).length, 1);
    throw Error('rollback model and raw together');
  }), /rollback model and raw together/);
  assert.equal(await prisma.user.count({ where: { id: rolledBackId } }), 0);
  assert.equal(await prisma.friend_group.count({ where: { user_id: rolledBackId } }), 0);
  const committed = await withTransaction(async query => {
    const result = await identity.insertUser<Insert>(userData(prefix + '_committed'), query);
    await query('INSERT INTO friend_group SET ?', { user_id: result.insertId, username: prefix, name: 'committed' });
    return result.insertId;
  });
  assert.equal((await identity.findPublicProfile<{ id: number }[]>([committed]))[0].id, committed);
  const storedDate = (await Query<Created[]>('SELECT created_at FROM "user" WHERE id=?', [committed]))[0].created_at;
  const modelDate = (await identity.findUserById<Created[]>([committed]))[0].created_at;
  assert.equal(storedDate.getTime(), modelDate.getTime(), 'model and raw reads interpret stored dates identically');
  assert.ok(Math.abs(storedDate.getTime() - legacyClock.getTime()) < 10000, 'model default timestamps retain the database wall clock');
  const instant = new Date(2026, 9, 20, 1, 2, 3);
  await Query('UPDATE "user" SET created_at=? WHERE id=?', [instant, committed]);
  const nativeDate = (await migrationPool.query<{ created_at: Date }>('SELECT created_at FROM "user" WHERE id=$1', [committed])).rows[0].created_at;
  assert.equal(nativeDate.getTime(), instant.getTime(), 'Date parameters retain the same instant as pg');
  assert.equal((await identity.findUserById<Created[]>([committed]))[0].created_at.getTime(), instant.getTime());
  const modelInstant = new Date(2026, 9, 20, 4, 5, 6);
  await ormQuery(Query, db => db.user.updateMany({ where: { id: committed }, data: { created_at: modelInstant } }), () => { throw Error('Expected ORM executor'); });
  const nativeModelDate = (await migrationPool.query<{ created_at: Date }>('SELECT created_at FROM "user" WHERE id=$1', [committed])).rows[0].created_at;
  assert.equal(nativeModelDate.getTime(), modelInstant.getTime(), 'model Date parameters retain the same instant as pg');
  const hostile = "not-a-user' OR 1=1 --";
  assert.deepEqual(await identity.findUserByUsername([hostile]), []);
  assert.deepEqual(await Query('SELECT id FROM "user" WHERE username=?', [hostile]), []);
  // Concurrent inserts must not read a different pooled connection's LAST_INSERT_ID.
  const ids = await Promise.all(Array.from({ length: 20 }, async (_, i) => {
    const username = prefix + '_' + i;
    const result = await Query<Insert>('INSERT INTO "user" (username,password,phone) VALUES (?,?,?)', [username, 'test-only', username]);
    assert.equal((await Query<{ username: string }[]>('SELECT username FROM "user" WHERE id=?', [result.insertId]))[0].username, username);
    return result.insertId;
  }));
  assert.equal(new Set(ids).size, 20);
  const rows = await Query<{ total: number }[]>('SELECT COUNT(*) AS total FROM "user" WHERE username LIKE ?', [prefix + '%']);
  assert.equal(typeof rows[0].total, 'number');
  assert.equal(rows[0].total, 21);
  console.log('[prisma] model/raw transaction commit, rollback, connection affinity, hostile values, concurrent insert IDs and numeric results passed');
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  try { await Query('DELETE FROM "user" WHERE username LIKE ?', [prefix + '%']); }
  finally { await closeDatabase(); }
});

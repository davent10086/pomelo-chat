#!/usr/bin/env node
/* eslint-disable no-console */
const { Client } = require('../server/node_modules/pg');

const runId = process.env.QA_RUN_ID;
const databaseUrl = process.env.DATABASE_URL_TEST || process.env.TEST_DATABASE_URL;
const redisUrl = process.env.REDIS_URL_TEST;
const redisKeyPrefix = process.env.REDIS_KEY_PREFIX;
if (!runId || !databaseUrl) throw new Error('QA_RUN_ID and DATABASE_URL_TEST are required for QA cleanup');

const parsed = new URL(databaseUrl);
const database = decodeURIComponent(parsed.pathname.slice(1));
if (!/(^|[_-])test([_-]|$)/i.test(database)) {
  throw new Error(`Refusing to clean non-test database: ${database}`);
}

const connection = new Client({connectionString:databaseUrl});
const query = async (sql,params) => (await connection.query(sql,params)).rows;

const cleanupRedis = async () => {
  if (!redisUrl || !redisKeyPrefix) return;
  const Redis = require('../server/node_modules/ioredis');
  const redis = new Redis(redisUrl);
  try {
    let cursor = '0';
    do {
      const [nextCursor, keys] = await redis.scan(cursor, 'MATCH', `${redisKeyPrefix}*`, 'COUNT', 100);
      cursor = nextCursor;
      if (keys.length) await redis.del(...keys);
    } while (cursor !== '0');
  } finally {
    redis.disconnect();
  }
};

(async () => {
  await connection.connect();
  const users = await query('SELECT id FROM "user" WHERE starts_with(username,$1)', ['qa_'+runId+'_']);
  const userIds = users.map(row => row.id);
  if (!userIds.length) return;
  const groups = await query(`SELECT id, room FROM group_chat WHERE creator_id = ANY($1)`, [userIds]);
  const groupIds = groups.map(row => row.id);
  const rooms = groups.map(row => row.room);
  const friends = await query(`SELECT f.room FROM friend f JOIN friend_group fg ON fg.id = f.group_id WHERE fg.user_id = ANY($1)`, [userIds]);
  rooms.push(...friends.map(row => row.room));
  const uniqueRooms = [...new Set(rooms.filter(Boolean))];

  await query('DELETE FROM mcp_audit_log WHERE user_id = ANY($1)', [userIds]);
  await query('DELETE FROM assistant_memory WHERE user_id = ANY($1)', [userIds]);
  await query('DELETE FROM assistant_task WHERE user_id = ANY($1)', [userIds]);
  if (uniqueRooms.length) {
    await query('DELETE FROM message WHERE room = ANY($1)', [uniqueRooms]);
    await query('DELETE FROM message_statistics WHERE room = ANY($1)', [uniqueRooms]);
    await query('DELETE FROM conversation WHERE room = ANY($1)', [uniqueRooms]);
  }
  if (groupIds.length) await query('DELETE FROM group_chat WHERE id = ANY($1)', [groupIds]);
  await query('DELETE FROM friend f USING friend_group fg WHERE fg.id=f.group_id AND fg.user_id = ANY($1)', [userIds]);
  await query('DELETE FROM friend_group WHERE user_id = ANY($1)', [userIds]);
  await query('DELETE FROM "user" WHERE id = ANY($1)', [userIds]);
  console.log(`[qa-cleanup] removed data for ${runId}`);
})().then(cleanupRedis).finally(() => connection.end()).catch(error => { console.error(error); process.exitCode = 1; });

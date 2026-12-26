import { createRequire } from 'node:module';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';

export async function startChatBackend(root, options = {}) {
  const instanceCount = Number(options.instances || process.env.BENCH_INSTANCES || 1);
  if (!Number.isInteger(instanceCount) || instanceCount < 1 || instanceCount > 4) throw new Error('BENCH_INSTANCES must be 1..4');
  const serverRoot = path.join(root, 'server');
  const require = createRequire(path.join(serverRoot, 'package.json'));
  const dotenv = require('dotenv');
  let fileEnv = {};
  try { fileEnv = dotenv.parse(await readFile(path.join(serverRoot, '.env'))); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const env = { ...fileEnv, ...process.env };
  const {Client, Pool} = require('pg');
  const testUrl = env.DATABASE_URL_TEST || env.PG_TEST_ADMIN_URL;
  const url = new URL(testUrl || 'postgresql://localhost');
  if (!testUrl) {
    url.hostname = env.DB_HOST || '127.0.0.1';
    url.port = env.DB_PORT || '5432';
    url.username = env.DB_USER || 'pomelo';
    url.password = env.DB_PASSWORD || '';
  }
  url.pathname='/postgres';
  const manager = new Client({connectionString:url.href});
  await manager.connect();
  let admin;
  const Redis = require('ioredis');
  const id = randomUUID().replaceAll('-', '');
  const database = `pomelo_benchmark_test_${id}`;
  const prefix = `benchmark:${id}:`;
  const uploadParent = path.join(root, 'tmp', 'benchmark-uploads');
  await mkdir(uploadParent, { recursive: true });
  const uploadRoot = await mkdtemp(path.join(uploadParent, 'run-'));
  if (path.dirname(uploadRoot) !== uploadParent || !path.basename(uploadRoot).startsWith('run-'))
    throw new Error('Unsafe benchmark upload directory');
  const redis = new Redis(env.REDIS_URL_TEST || env.REDIS_URL || { host: env.REDIS_HOST || '127.0.0.1', port: Number(env.REDIS_PORT || 6379), password: env.REDIS_PASSWORD || undefined, db: Number(env.REDIS_DB || 0) }, { lazyConnect: true, maxRetriesPerRequest: 1 });
  const messageErrorTypes = {};
  let child;
  const instances = [];
  const jwtSecret = randomUUID();
  let created = false;
  let closed = false;
  async function dropBenchmarkDatabase() {
    if (!created || !/^pomelo_benchmark_test_[a-f0-9]{32}$/.test(database)) return;
    await admin?.end();
    // Allow transient connections to leave without signalling other roles.
    for (let attempt = 0; ; attempt++) {
      try {
        await manager.query('DROP DATABASE "' + database + '"');
        return;
      } catch (error) {
        if (error.code !== '55006' || attempt >= 2) throw error;
        await new Promise(resolve => setTimeout(resolve, 500));
      }
    }
  }
  async function close() {
    if (closed) return;
    closed = true;
    for (const instance of instances) if (instance.child && instance.child.exitCode === null && instance.child.signalCode === null)
      await new Promise(resolve => { instance.child.once('exit', resolve); instance.child.kill(); });
    try {
      if (redis.status === 'ready') {
        let cursor = '0';
        do {
          const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
          cursor = next;
          if (keys.length) await redis.del(...keys);
        } while (cursor !== '0');
      }
    } finally {
      redis.disconnect();
      try {
        await dropBenchmarkDatabase();
      } finally {
        await manager.end();
        await rm(uploadRoot, { recursive: true, force: true });
      }
    }
  }
  try {
    await redis.connect();
    await redis.ping();
    await manager.query('CREATE DATABASE "'+database+'"');
    created = true;
    const reservation = createServer();
    await new Promise(resolve => reservation.listen(0, '127.0.0.1', resolve));
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    url.pathname='/'+database;
    admin=new Client({connectionString:url.href});
    await admin.connect();
    async function launchInstance(index, instancePort) {
    let readyResolve, readyReject;
    const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
    const timer = setTimeout(() => readyReject(new Error('Isolated backend startup timed out')), 60000);
    const redisTarget = env.REDIS_URL_TEST || env.REDIS_URL;
    const instance = instances[index] || { index, port: instancePort, base: `http://127.0.0.1:${instancePort}`, logs: '' };
    const compiled = options.compiled === true;
    const entry = compiled ? 'dist/index.js' : 'src/index.ts';
    const preload = env.BENCH_DIAGNOSTIC_PRELOAD;
    const processChild = spawn(process.execPath, [
      ...(compiled ? [] : ['-r', require.resolve('ts-node/register/transpile-only')]),
      ...(preload ? ['-r', preload] : []), entry
    ], {
      cwd: serverRoot,
      env: { ...env, NODE_ENV: compiled ? 'production' : 'test',
        ...(compiled ? { APP_ENV: 'test', DB_AUTO_MIGRATE: 'true', DATABASE_URL: url.href } : {}),
        PORT: String(instancePort), DATABASE_URL_TEST: url.href, REDIS_KEY_PREFIX: prefix, UPLOAD_ROOT: uploadRoot,
        ...(redisTarget ? { REDIS_URL: redisTarget } : {}), JWT_SECRET: jwtSecret, TS_NODE_FILES: 'true', REQUEST_LOGS: 'false',
        AI_VECTOR_SEARCH:'false', AI_API_KEY: '', DASHSCOPE_API_KEY: '', DEEPSEEK_API_KEY: '', MCP_SERVERS_JSON: '[]', LIVEKIT_API_KEY: '', LIVEKIT_API_SECRET: '' },
      stdio: ['ignore', 'pipe', 'pipe', ...(env.BENCH_DIAGNOSTIC_PRELOAD ? ['ipc'] : [])]
    });
    instance.child = processChild; instance.pid = processChild.pid; instances[index] = instance;
    processChild.stdout.on('data', data => { instance.logs += data.toString(); if (data.toString().includes('Server listening')) readyResolve(); });
    processChild.stderr.on('data', data => { instance.logs += data.toString(); const text = data.toString(); if (text.includes('[message] ws message error:')) { const kind = /deadlock/i.test(text) ? 'database_deadlock' : /lock wait timeout/i.test(text) ? 'database_lock_timeout' : /duplicate/i.test(text) ? 'database_duplicate' : /pool|connection/i.test(text) ? 'database_connection' : 'other_message_error'; messageErrorTypes[kind] = (messageErrorTypes[kind] || 0) + (text.match(/\[message\] ws message error:/g) || []).length; } if (/服务启动失败/.test(data.toString())) readyReject(new Error('Backend startup failed; check local PostgreSQL/Redis configuration')); });
    processChild.once('error', readyReject);
    processChild.once('exit', code => readyReject(new Error(`Backend exited (${code})`)));
    try { await ready; } finally { clearTimeout(timer); }
    return instance;
    }
    child = (await launchInstance(0, port)).child;
    for (let index = 1; index < instanceCount; index++) {
      const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
      const nextPort = socket.address().port; await new Promise(resolve => socket.close(resolve));
      await launchInstance(index, nextPort);
    }
    async function stopInstance(index) {
      const target = instances[index].child;
      if (target.exitCode === null && target.signalCode === null) await new Promise(resolve => { target.once('exit', resolve); target.kill(); });
    }
    async function restartInstance(index) { await stopInstance(index); return launchInstance(index, instances[index].port); }
    async function controlInstance(index, command) {
      const target = instances[index].child, requestId = randomUUID();
      return new Promise((resolve, reject) => {
        const listener = message => { if (message.requestId === requestId) { clearTimeout(timer); target.off('message', listener); message.error ? reject(new Error(message.error)) : resolve(message.result); } };
        const timer = setTimeout(() => { target.off('message', listener); reject(new Error('Diagnostic command timed out')); }, 10000);
        target.on('message', listener); target.send({ ...command, requestId });
      });
    }
    const base = `http://127.0.0.1:${port}`;
    const password = options.loginPassword ?? randomUUID();
    const api = async (route, body, token) => {
      const response = await fetch(`${base}/api/chat/v1/${route}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const result = await response.json();
      if (!response.ok || result.code !== 200) throw new Error(`Fixture API ${route} failed (${response.status}, ${result.code})`);
      return result.data;
    };
    // Seed users cheaply, then exercise real login, friend APIs and message persistence.
    const bcrypt = require('bcrypt');
    const hash = await bcrypt.hash(password, 10);
    const names = Array.from({ length: 11 }, (_, i) => `bench_user_${i}`);
    for (let i = 0; i < names.length; i++) {
      await admin.query('INSERT INTO "user" (username, password, phone, avatar, name) VALUES ($1, $2, $3, $4, $5)', [names[i], hash, `1390000${String(i).padStart(4, '0')}`, '', i === 0 ? 'Benchmark User' : `Benchmark Contact ${i}`]);
      await admin.query('INSERT INTO friend_group (user_id, username, name) SELECT id, username, $1 FROM "user" WHERE username = $2', ['我的好友', names[i]]);
    }
    const auth = await api('auth/login', { username: names[0], password });
    const {rows:peers} = await admin.query('SELECT id, username FROM "user" WHERE username <> $1 ORDER BY id', [names[0]]);
    for (const peer of peers) await api('friend/add_friend', { id: peer.id, username: peer.username }, auth.token);
    const rooms = await api('message/chat_list', undefined, auth.token);
    if (rooms.length !== 10) throw new Error(`Expected 10 fixture conversations, got ${rooms.length}`);
    const selected = rooms[0];
    const WebSocket = require('ws');
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`${base.replace('http:', 'ws:')}/api/chat/v1/message/connect_chat?room=${encodeURIComponent(selected.room)}&id=${auth.info.id}&type=private`, ['pomelo-token', auth.token]);
      // Seed below admission budgets; fixture traffic is outside measured phases.
      const fixtureGap = Math.ceil(1100 / Math.min(
        Number(env.MESSAGE_USER_RATE || 5), Number(env.MESSAGE_PRIVATE_RATE || 10), Number(env.MESSAGE_GLOBAL_RATE || 250)));
      const timeout = setTimeout(() => { ws.close(); reject(new Error('Fixture message seeding timed out')); }, 30000 + fixtureGap * 120);
      let nextSend;
      ws.once('close', () => clearTimeout(nextSend));
      let sent = 0;
      const send = () => { sent++; ws.send(JSON.stringify({ sender_id: auth.info.id, receiver_id: selected.receiver_id, content: `benchmark-message-${String(sent).padStart(3, '0')}`, type: 'text', clientMsgId: `benchmark-${id}-${sent}` })); };
      ws.on('message', raw => {
        const frame = JSON.parse(raw.toString());
        if (frame.name === 'history' && sent === 0) send();
        else if (frame.name === 'ack') { if (sent === 60) { clearTimeout(timeout); ws.close(); resolve(); } else nextSend = setTimeout(send, fixtureGap); }
        else if (frame.name === 'error') { clearTimeout(timeout); ws.close(); reject(new Error('Fixture message rejected')); }
      });
      ws.on('error', error => { clearTimeout(timeout); reject(error); });
    });
    // Extra fixtures are created only inside this invocation's temporary database.
    let nextPeerId = 0;
    async function createIndependentPeers(count, includeReceivers = false) {
      const clients = [];
      for (let pairIndex = 0; pairIndex < count; pairIndex++) {
        const i = nextPeerId++;
        const pair = [];
        for (const side of ['sender', 'receiver']) {
          const username = 'load_' + side + '_' + i;
          await admin.query('INSERT INTO "user" (username, password, phone, avatar, name) VALUES ($1, $2, $3, $4, $5)', [username, hash, '138' + String(i * 2 + pair.length).padStart(8, '0'), '', username]);
          await admin.query('INSERT INTO friend_group (user_id, username, name) SELECT id, username, $1 FROM "user" WHERE username = $2', ['我的好友', username]);
          const {rows:records} = await admin.query('SELECT id, username FROM "user" WHERE username = $1', [username]);
          pair.push(records[0]);
        }
        const session = await api('auth/login', { username: pair[0].username, password });
        await api('friend/add_friend', pair[1], session.token);
        const conversations = await api('message/chat_list', undefined, session.token);
        if (conversations.length !== 1) throw new Error('Expected one independent room');
        const receiverAuth = includeReceivers ? await api('auth/login', { username: pair[1].username, password }) : undefined;
        clients.push({ auth: session, receiverAuth, room: conversations[0] });
      }
      return clients;
    }
    // Only fixtures bypass group creation. Sessions and delivery still use the real service.
    async function seedBroadcastGroup(ids) {
      const room = randomUUID();
      const {rows} = await admin.query('INSERT INTO group_chat (name,creator_id,room) VALUES ($1,$2,$3) RETURNING id', ['Broadcast', ids[0], room]);
      const members = await admin.query('INSERT INTO group_members (group_id,user_id,nickname) SELECT $1,id,username FROM "user" WHERE id=ANY($2::int[])', [rows[0].id, ids]);
      if (members.rowCount !== ids.length) throw Error('Invalid broadcast fixture');
      return room;
    }
    async function probeDatabase() {
      await admin.query('CREATE TABLE benchmark_probe (id BIGSERIAL PRIMARY KEY, payload VARCHAR(64))', []);
      const pool = new Pool({connectionString:url.href,max:10});
      const results = [];
      try {
        for (const mode of ['select', 'autocommit-insert', 'transaction-insert']) {
          let count=0, errors=0; const start=performance.now(), until=start+8000;
          await Promise.all(Array.from({length:10},async()=>{const connection=await pool.connect();try{while(performance.now()<until){try{if(mode==='select') await connection.query('SELECT 1');else if(mode==='autocommit-insert')await connection.query('INSERT INTO benchmark_probe (payload) VALUES ($1)',['probe']);else {await connection.query('BEGIN');await connection.query('INSERT INTO benchmark_probe (payload) VALUES ($1)',['probe']);await connection.query('COMMIT');}count++;}catch(e){errors++;await connection.query('ROLLBACK');}}}finally{connection.release();}}));
          results.push({mode,concurrency:10,count,errors,perSecond:count/((performance.now()-start)/1000)});
        }
      } finally { await pool.end(); }
      return results;
    }
    async function databaseDiagnostics() {
      const {rows:status} = await admin.query('SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()');
      const {rows:indexes} = await admin.query("SELECT indexname AS name,indexdef AS definition FROM pg_indexes WHERE tablename='message'");
      return {deadlock:status[0]?.deadlocks,indexes};
    }
    async function auditMessages() {
      const {rows:counts} = await admin.query('SELECT COUNT(*)::int AS messages FROM message', []);
      const {rows:sequenceErrors} = await admin.query('SELECT room, COUNT(*) AS total, COUNT(DISTINCT room_seq) AS distinct_seq, MIN(room_seq) AS first_seq, MAX(room_seq) AS last_seq FROM message GROUP BY room HAVING MIN(room_seq) <> 1 OR MAX(room_seq) <> COUNT(*) OR COUNT(DISTINCT room_seq) <> COUNT(*)', []);
      const {rows:statisticsErrors} = await admin.query('SELECT s.room, s.total, COUNT(m.id) AS actual FROM message_statistics s LEFT JOIN message m ON m.room=s.room GROUP BY s.room,s.total HAVING s.total <> COUNT(m.id)', []);
      const {rows:outbox} = await admin.query('SELECT COUNT(*)::int AS pending FROM message_outbox WHERE delivered_at IS NULL', []);
      return { ...counts[0], sequenceErrors, statisticsErrors, pendingOutbox: outbox[0].pending };
    }
    const {rows:version} = await admin.query('SELECT VERSION() AS version');
    // Revocation regression helper; admin is connected only to this invocation's temporary DB.
    async function revokeRoomAccess(userId, room, type = 'private') {
      if (type === 'private') await admin.query('DELETE FROM friend WHERE room=$1 AND group_id IN (SELECT id FROM friend_group WHERE user_id=$2)', [room, userId]);
      else if (type === 'group') await admin.query('DELETE FROM group_members WHERE user_id=$1 AND group_id IN (SELECT id FROM group_chat WHERE room=$2)', [userId, room]);
      else throw new Error('Invalid test room type');
    }
    return { backendPid: child.pid, instances, stopInstance, restartInstance, controlInstance, revokeRoomAccess,
      versions: { postgresql: version[0].version, redis: /redis_version:([^\r\n]+)/.exec(await redis.info('server'))?.[1] },
      auditMessages, seedBroadcastGroup, probeDatabase, databaseDiagnostics, messageErrorTypes, createIndependentPeers, base, auth, rooms, selectedRoom: selected.room, dataset: { users: 11, privateConversations: 10, selectedConversationMessages: 60, lastMessage: 'benchmark-message-060' }, close };
  } catch (error) { await close(); throw error; }
}

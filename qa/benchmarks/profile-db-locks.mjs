import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require=createRequire(path.resolve('server/package.json'));
const {Client}=require('pg');
const env={...require('dotenv').parse(fs.readFileSync('server/.env')),...process.env};
const url=env.DATABASE_URL_TEST || env.PG_TEST_ADMIN_URL;
const db=new Client(url ? {connectionString:url} : {
 host:env.DB_HOST,port:Number(env.DB_PORT||5432),user:env.DB_USER,password:env.DB_PASSWORD,database:env.DB_NAME
});
const snapshots=[];
const output=env.PROFILE_LOCK_OUTPUT || 'test-results/pg-locks.json';
let config;
try {
 await db.connect();
 config=(await db.query("SELECT version(), current_setting('synchronous_commit') AS synchronous_commit")).rows;
 for(let i=0;i<20;i++){
  const {rows:locks}=await db.query(`SELECT a.datname,a.pid,l.locktype,l.mode,pg_blocking_pids(a.pid) blockers
     FROM pg_stat_activity a JOIN pg_locks l ON l.pid=a.pid
     WHERE NOT l.granted AND starts_with(a.datname,'pomelo_benchmark_test_')`);
  const {rows:status}=await db.query("SELECT datname,numbackends,deadlocks,blks_read,blks_hit FROM pg_stat_database WHERE starts_with(datname,'pomelo_benchmark_test_')");
  snapshots.push({time:new Date().toISOString(),locks,status});
  await new Promise(resolve=>setTimeout(resolve,500));
 }
} finally {
 await db.end();
 fs.mkdirSync(path.dirname(output),{recursive:true});
 fs.writeFileSync(output,JSON.stringify({config,snapshots},null,2));
}

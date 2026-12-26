import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { criteria, assessRates } from './capacity-assessment.mjs';

const rates = (process.env.CAPACITY_RATES || '50,100,150,200').split(',').map(Number);
const seconds = Number(process.env.CAPACITY_SECONDS || 30);
const rounds = Number(process.env.CAPACITY_ROUNDS || 3);
const warmup = Number(process.env.CAPACITY_WARMUP_SECONDS || 5);
if (rates.some((n, i) => !Number.isInteger(n) || n < 1 || n > 5000 || (i && n <= rates[i - 1])) ||
    !Number.isInteger(seconds) || seconds < 5 || seconds > 120 || !Number.isInteger(warmup) || warmup < 5 || warmup > 120 ||
    !Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw Error('Invalid capacity ladder configuration');
const out = path.resolve('test-results', `capacity-ladder-${new Date().toISOString().replace(/[:.]/g, '-')}`);
await mkdir(out, { recursive: true });
const hash = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const report = { started: new Date().toISOString(), rates, seconds, rounds, warmup, criteria,
  scope: '100 independent private conversations, 200 connected clients, one local backend; real persistence and both recipient events. Queue and Outbox protection remain enabled. Same host runs generator, backend, PostgreSQL and Redis. One-percent rejection and 500ms P95 are assessment choices, not product requirements. All rounds must pass, starting at the lowest rate. Highest passing tested offered rate is not proven maximum capacity.',
  host: { node: process.version, cpu: os.cpus()[0].model, logicalCpus: os.cpus().length, memoryGiB: os.totalmem()/2**30 },
  sources: { benchmark: await hash('qa/benchmarks/calibrate-admission.mjs'), pressure: await hash('server/src/modules/messaging/pressure.ts'), bypass: await hash('qa/benchmarks/capacity-no-bucket.cjs') }, runs: [] };
const save = () => writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
await save();
let failed = false;
for (let round = 1; round <= rounds; round++) {
  for (const mode of (round % 2 ? ['default', 'no-bucket'] : ['no-bucket', 'default'])) {
    console.log(`START round ${round} ${mode}`);
    const env = { ...process.env, BENCH_INSTANCES: '1', CALIBRATION_PROFILES: 'steady', CALIBRATION_SECONDS: String(seconds),
      CAPACITY_RATES: rates.join(','), CAPACITY_WARMUP_SECONDS: String(warmup), AUTH_IP_RATE_LIMIT_MAX: '100000', AUTH_ACCOUNT_RATE_LIMIT_MAX: '100000' };
    delete env.CALIBRATION_PHASES;
    delete env.BENCH_DIAGNOSTIC_PRELOAD;
    if (mode === 'no-bucket') env.BENCH_DIAGNOSTIC_PRELOAD = path.resolve('qa/benchmarks/capacity-no-bucket.cjs');
    const child = spawn(process.execPath, ['qa/benchmarks/calibrate-admission.mjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', b => { const s = b.toString(); log += s; process.stdout.write(s); });
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    await writeFile(path.join(out, `round-${round}-${mode}.log`), log);
    const reportPath = /Report: (.+)/.exec(log)?.[1]?.trim();
    let trial;
    try { trial = JSON.parse(await readFile(path.join(reportPath, 'report.json'), 'utf8')).trials[0]; } catch { /* recorded as failed */ }
    const bypassLog = mode !== 'no-bucket' || (reportPath && (await readFile(path.join(reportPath, 'steady-backend-0.log'), 'utf8').catch(() => '')).includes('CAPACITY BENCHMARK: message token buckets bypassed'));
    const run = { round, mode, exitCode: code, reportPath: reportPath || null, bypassVerified: !!bypassLog, trial };
    report.runs.push(run); await save();
    // Exit 1 may reflect a measured integrity failure; retain it as a failed stage.
    if (![0, 1].includes(code) || !trial?.completed || !bypassLog) { failed = true; console.error('Run failed; stopping ladder.'); break; }
  }
  if (failed) break;
}
report.completed = !failed && report.runs.length === rounds * 2;
report.results = Object.fromEntries(['default', 'no-bucket'].map(mode => [mode,
  assessRates(rates, Array.from({ length: rounds }, (_, i) => report.runs.find(r => r.mode === mode && r.round === i + 1)?.trial))]));
report.finished = new Date().toISOString();
await save();
console.log(`Capacity report: ${out}`);
if (!report.completed) process.exitCode = 1;

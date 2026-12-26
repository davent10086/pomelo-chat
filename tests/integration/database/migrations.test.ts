const { serverRequire, serverRoot: testServerRoot } = require("../../helpers/paths.cjs");
process.env.NODE_ENV = 'test';
// Validate before spawning ANY child that can initialize or mutate the database.
serverRequire('dotenv').config({ path: require('node:path').join(testServerRoot, '.env'), quiet: true });
const testUrl = process.env.DATABASE_URL_TEST || process.env.TEST_DATABASE_URL;
if (!testUrl || !/(^|[_-])test([_-]|$)/i.test(decodeURIComponent(new URL(testUrl).pathname.slice(1))))
  throw new Error('DATABASE_URL_TEST must name an explicit test database');
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const serverRoot = testServerRoot;
const runMigration = () => execFileSync(process.execPath, [
  path.join(serverRoot, 'node_modules', 'ts-node', 'dist', 'bin.js'),
  '--files',
  'src/model/migrate.ts'
], {
  cwd: serverRoot,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe']
});

const runScenario = (scenario: 'concurrent' | 'legacy') =>
  execFileSync(process.execPath, ['-r', 'ts-node/register/transpile-only',
    path.join(__dirname, 'migration-scenario.ts'), scenario], {
    cwd: serverRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000
  });
const concurrent = runScenario('concurrent');
assert.match(concurrent, /\[db:migrate\] concurrent completed/);
assert.equal((concurrent.match(/concurrent completed/g)||[]).length,1);
const first = runMigration();
const second = runMigration();
for (const output of [first, second]) {
  assert.match(output, /\[db:migrate\] completed/);
  assert.doesNotMatch(output, /PostgreSQL 数据表初始化\/迁移失败/);
  assert.doesNotMatch(output, /ER_CANT_DROP_FIELD_OR_KEY/);
}

// Exercise an existing pre-index outbox, including in-flight and delivered records.
const legacy = runScenario('legacy');
assert.match(legacy,/legacy outbox backfill preserves/);

console.log('[db-migrations] concurrent initialization is serialized and repeated migration is idempotent');

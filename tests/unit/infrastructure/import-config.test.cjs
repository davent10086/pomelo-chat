const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { serverRequire } = require('../../helpers/paths.cjs');
serverRequire('ts-node/register/transpile-only');
const { loadConfigs } = serverRequire('./scripts/import-mysql.ts');

test('MySQL import accepts only distinct regular env files in the configured directory', t => {
  const root = fs.mkdtempSync(path.join(process.env.TEST_TMPDIR || os.tmpdir(), 'import-config-'));
  const previous = process.env.POMELO_IMPORT_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.POMELO_IMPORT_DIR;
    else process.env.POMELO_IMPORT_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.env.POMELO_IMPORT_DIR = root;
  fs.writeFileSync(path.join(root, 'mysql.env'), 'DB_NAME=source');
  fs.writeFileSync(path.join(root, 'postgres.env'), 'DB_NAME=target');
  fs.mkdirSync(path.join(root, 'directory.env'));
  fs.writeFileSync(path.join(root, 'unrelated.txt'), 'DB_NAME=other');
  assert.deepEqual(loadConfigs('mysql.env', 'postgres.env').map(config => config.DB_NAME), ['source', 'target']);
  for (const name of ['../mysql.env', path.join(root, 'mysql.env'), 'directory.env', 'unrelated.txt', undefined]) {
    assert.throws(() => loadConfigs(name, 'postgres.env'), /distinct/);
    assert.throws(() => loadConfigs('mysql.env', name), /distinct/);
  }
  assert.throws(() => loadConfigs('mysql.env', 'mysql.env'), /distinct/);
});

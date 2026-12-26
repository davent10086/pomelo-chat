/** Compatibility entry; canonical test: tests/integration/database/migrations.test.ts. */
if (require.main === module) {
  require("../../tests/run.cjs").main(["integration","--filter","migrations.test.ts"]).then(code => { process.exitCode = code; }).catch(error => { console.error(error.message); process.exitCode = 1; });
} else {
  require('ts-node/register/transpile-only');
  module.exports = require("../../tests/integration/database/migrations.test.ts");
}

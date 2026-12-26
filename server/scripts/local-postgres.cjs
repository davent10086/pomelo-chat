// Only opt-in development instances created outside the service manager.
require('dotenv/config');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const dir = process.env.POMELO_LOCAL_PGDATA;
if (
	dir &&
	process.env.NODE_ENV !== 'production' &&
	!process.env.DATABASE_URL &&
	process.env.DB_HOST === '127.0.0.1'
) {
	const ctl = process.env.POMELO_PG_CTL || 'pg_ctl';
	const run = args => spawnSync(ctl, ['-D', dir, ...args], { windowsHide: true, stdio: 'ignore' });
	const state = run(['status']);
	if (state.error) throw state.error;
	if (
		state.status === 3 &&
		run(['-w', '-l', path.join(path.dirname(dir), 'pg.log'), 'start']).status !== 0
	)
		throw Error('PostgreSQL startup failed. Check pg.log in the local cluster directory.');
	if (![0, 3].includes(state.status)) throw Error('Cannot inspect local PostgreSQL instance');
}

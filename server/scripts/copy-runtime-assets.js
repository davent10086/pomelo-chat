const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
fs.cpSync(
	path.join(root, 'src/infrastructure/database'),
	path.join(root, 'dist/infrastructure/database'),
	{ recursive: true, filter: p => !p.endsWith('.ts') }
);

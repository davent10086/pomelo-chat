import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(__dirname, '..');
fs.cpSync(
	path.join(root, 'src/infrastructure/database'),
	path.join(root, 'dist/infrastructure/database'),
	{ recursive: true, filter: p => !p.endsWith('.ts') }
);

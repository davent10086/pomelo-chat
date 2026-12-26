const assert = require('node:assert/strict');
const test = require('node:test');
const {checkSources} = require('../../server/scripts/test-architecture');

test('all backend layers reject removed compatibility imports', () => {
	for (const file of ['controller/routes/assistant.ts', 'composition.ts', 'modules/assistant/agent.ts']) {
		assert.ok(checkSources({ [file]: "import { old } from '" + (file.includes('/') ? '../../service/assistant/agent' : './service/assistant/agent') + "';" }).some(error => error.includes('legacy import')));
	}
});

test('architecture check rejects internal imports, transport leakage and module cycles', () => {
	const errors = checkSources({
		'modules/social/application.ts': "import {save} from '../messaging/persistence'; import type {Request} from 'express';",
		'modules/messaging/application.ts': "import {authorize} from '../social/public';"
	});
	assert.ok(errors.some(error => error.includes('internal file')));
	assert.ok(errors.some(error => error.includes('transport dependency')));
	assert.ok(errors.some(error => error.includes('module cycle')));
});

test('architecture check accepts transaction contracts and public APIs but rejects foreign writes', () => {
	assert.deepEqual(checkSources({
		'modules/social/contracts.ts': "import type {Message} from '../messaging/contracts';",
		'modules/messaging/application.ts': "import {authorize} from '../social/public';"
	}), []);
	assert.ok(checkSources({'modules/assistant/repository.ts': "const sql = 'INSERT INTO message SET ?';"}).some(error => error.includes('writes table owned elsewhere')));
	assert.ok(checkSources({'read-models/query.ts': "const sql = 'DELETE FROM user WHERE id = ?';"}).some(error => error.includes('write in read model')));
});

test('Prisma preserves repository ownership and forbids ORM access in application services', () => {
	assert.deepEqual(checkSources({ 'modules/identity/repository.ts': 'db.user.create({ data: {} });' }), []);
	assert.ok(checkSources({ 'modules/social/repository.ts': 'db.user.updateMany({ data: {} });' }).some(error => error.includes('Prisma model owned elsewhere')));
	assert.ok(checkSources({ 'modules/social/application.ts': "import { prisma } from '../../infrastructure/prisma';" }).some(error => error.includes('ORM access outside repository')));
});

test('repositories, queries, transport and module entry directories support feature splits', () => {
	assert.deepEqual(checkSources({
		'modules/messaging/repositories/embedding.ts': "import {Query} from '../../../infrastructure/database-query'; Query('INSERT INTO message_embedding VALUES (?)');",
		'modules/messaging/outbox.repository.ts': "const sql = 'UPDATE message_outbox SET attempts=1'",
		'modules/messaging/queries/search.ts': "import {prisma} from '../../../infrastructure/prisma'; prisma.message.findMany()",
		'modules/messaging/search.query.ts': "const sql = 'SELECT * FROM message'",
		'modules/assistant/transport/stream.ts': "import type {Request} from 'express';",
		'modules/assistant/tools.ts': "import {search} from '../messaging/public/search'; import type {Message} from '../messaging/contracts/events'; function query(x:string){return x}; query('ok')"
	}), []);
});

test('runtime contracts form dependency edges, type-only imports and exports do not', () => {
	const sources = {
		'modules/social/application.ts': "import {enqueue} from '../messaging/contracts';",
		'modules/messaging/application.ts': "export {authorize} from '../social/public';"
	};
	assert.match(checkSources(sources).join(), /module cycle/);
	sources['modules/messaging/application.ts'] = "export {type User} from '../social/contracts/user';";
	assert.deepEqual(checkSources(sources), []);
	assert.match(checkSources({'modules/social/a.ts': "import {x} from '../messaging/internal/public'"}).join(), /internal file/);
});

test('SQL ownership includes quoted tables, CTEs, and read-only ORM writes', () => {
	for (const sql of ['UPDATE "user" SET name=?', 'WITH removed AS (DELETE FROM public."user" RETURNING *) SELECT * FROM removed']) {
		assert.match(checkSources({'modules/social/repository.ts': "const sql = '"+sql+"'"}).join(), /owned elsewhere/);
	}
	for (const body of ["const sql = 'DELETE FROM message'", 'prisma.message.updateMany({})']) {
		assert.match(checkSources({'modules/messaging/queries/search.ts': body}).join(), /write in read model/);
	}
	assert.match(checkSources({'modules/assistant/repository.ts': 'db.unregistered.upsert({})'}).join(), /Prisma model/);
	assert.match(checkSources({'modules/assistant/a.ts': "import {Query as run} from '../../infrastructure/database-query'"}).join(), /direct SQL/);
	assert.match(checkSources({'modules/social/a.ts': "withTransaction(async execute => execute(statement))"}).join(), /SQL execution/);
});

test('table owners are unique and cover the schema, length warnings do not block CI', () => {
	const {checkOwnership} = require('../checks/architecture.check.cjs');
	const issues = checkOwnership(new Set(['message', 'new_table']), {a:['message'], b:['message','obsolete']});
	assert.equal(issues.length, 3);
	const warnings = [];
	assert.deepEqual(checkSources({'modules/social/a.ts': '// line\n'.repeat(510)}, warnings), []);
	assert.equal(warnings.length, 1);
});

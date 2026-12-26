require('dotenv/config');
require('ts-node/register/transpile-only');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
assert(process.env.DATABASE_URL_TEST);
process.env.NODE_ENV = 'test';
process.env.AI_VECTOR_SEARCH = 'true';
process.env.REDIS_KEY_PREFIX = 'test:' + randomUUID() + ':';
const { initDatabase, closeDatabase } = require('../src/infrastructure/database');
const { Query } = require('../src/infrastructure/database-query');
const { better_chat } = require('../src/infrastructure/redis');
const { executePomeloTool } = require('../src/modules/assistant/tools/pomelo-tools');
const { indexBatch } = require('../src/modules/messaging/indexing');
const { embeddingModel, embedTexts } = require('../src/modules/assistant/embeddings');
const room = 'group_' + randomUUID();
async function run() {
	await initDatabase();
	const { insertId: userId } = await Query('INSERT INTO "user" SET ?', {
		username: room,
		password: 'fixture',
		phone: room
	});
	try {
		const { insertId: group } = await Query('INSERT INTO group_chat SET ?', {
			creator_id: userId,
			name: room,
			room
		});
		await Query('INSERT INTO group_members SET ?', {
			group_id: group,
			user_id: userId,
			nickname: 'fixture'
		});
		const { insertId: id } = await Query('INSERT INTO message SET ?', {
			sender_id: userId,
			receiver_id: group,
			content: '明天下午两点大家碰个头，讨论新版本上线安排',
			room,
			type: 'group',
			media_type: 'text'
		});
		const search = (query, semantic) =>
			executePomeloTool({ userId }, { name: 'search_messages', args: { room, query, semantic } });
		const question = '项目会议几点开始';
		assert.equal((await search(question, false)).matches.length, 0);
		assert.equal(await indexBatch(embeddingModel, embedTexts, room), 1);
		const result = await search(question, true);
		assert.equal(result.retrieval, 'hybrid');
		assert.equal(result.matches[0]?.id, id);
		process.env.AI_VECTOR_SEARCH = 'false';
		const fallback = await search('上线', true);
		assert.equal(fallback.retrieval, 'keyword-fallback');
		assert.equal(fallback.matches[0]?.id, id);
		await Query('UPDATE message SET recalled_at=now() WHERE id=?', [id]);
		assert.equal(
			(await Query('SELECT message_id FROM message_embedding WHERE message_id=?', [id])).length,
			0
		);
		assert.equal((await search('上线', false)).matches.length, 0);
		console.log('Qwen paraphrase retrieval, keyword fallback and recall invalidation passed');
	} finally {
		await Query('DELETE FROM "user" WHERE id=?', [userId]);
	}
}
run()
	.catch(e => {
		console.error(e);
		process.exitCode = 1;
	})
	.finally(async () => {
		better_chat.disconnect();
		await closeDatabase();
	});

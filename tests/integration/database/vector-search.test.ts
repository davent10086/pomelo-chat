// @tags assistant database
import test from 'node:test';
import assert from 'node:assert/strict';
if (process.env.TEST_LAYER !== 'integration') throw new Error('Integration test runner required');
require('../../helpers/environment.cjs').assertTestTarget(process.env.DATABASE_URL_TEST);
import db, { initDatabase, closeDatabase } from '../../../server/src/infrastructure/database';
import { Query } from '../../../server/src/infrastructure/database-query';
import { indexBatch } from '../../../server/src/modules/messaging/indexing';
import { storeEmbedding } from '../../../server/src/modules/messaging/repositories/embedding.repository';
import { executePomeloTool } from '../../../server/src/modules/assistant/tools/pomelo-tools';
import { better_chat } from '../../../server/src/infrastructure/redis';
import * as model from '../../../server/src/modules/assistant/embeddings';
type Insert = { insertId: number };
const vector = (index: number) => JSON.stringify(Array.from({length:1024}, (_,i) => Number(i === index)));

test('pgvector: read-only online ranking, CLI backfill, access, fallback and invalidation', async t => {
	t.after(closeDatabase);
	t.after(() => better_chat.disconnect());
	process.env.AI_VECTOR_SEARCH = 'false';
	await initDatabase();
	assert.equal((await db.query("SELECT to_regclass('public.message_embedding') AS name")).rows[0].name, null);
	const available = await db.query("SELECT 1 FROM pg_available_extensions WHERE name='vector' AND (installed_version IS NOT NULL OR current_setting('is_superuser')='on')");
	if (!available.rowCount && !process.env.CI) return t.skip('Requires a pgvector-enabled test template or a test role able to install vector');
	process.env.AI_VECTOR_SEARCH = 'true';
	await initDatabase();
	await initDatabase();
	const room = 'vector-test';
	const user = (await Query<Insert>('INSERT INTO "user" (username,password,phone) VALUES (?,?,?)', [room,'test',room])).insertId;
	const group = (await Query<Insert>('INSERT INTO group_chat (name,creator_id,room) VALUES (?,?,?)', [room,user,room])).insertId;
	await Query('INSERT INTO group_members (group_id,user_id,nickname) VALUES (?,?,?)', [group,user,room]);
	const conversation = (await Query<Insert>('INSERT INTO conversation (room,type,target_id) VALUES (?,?,?)',[room,'group',group])).insertId;
	const add = async (text: string,seq: number) => (await Query<Insert>(
		'INSERT INTO message (conversation_id,sender_id,receiver_id,content,room,type,media_type,room_seq) VALUES (?,?,?,?,?,?,?,?)',
		[conversation,user,group,text,room,'group','text',seq])).insertId;
	const exact = await add('meeting notes',1);
	const similar = await add('calendar invite',2);
	const unrelated = await add('dinner',3);
	const search = async (actor = user, args = {}) => {
		const result = await executePomeloTool({userId: actor, currentRoom: room},
			{name: 'search_messages', args: {query: 'meeting', semantic: true, ...args}});
		assert(Array.isArray(result.matches));
		return { ...result, matches: result.matches, retrieval: result.retrieval, hasMore: result.hasMore };
	};
	const provider = t.mock.method(model, 'embedTexts', async (inputs: string[]) => {
		assert.deepEqual(inputs,['meeting']);
		return [vector(0)];
	});
	const count = async () => (await db.query('SELECT count(*)::int AS n FROM message_embedding')).rows[0].n;
	await assert.rejects(search(user+1), err => err instanceof Error && 'code' in err && err.code === 'TARGET_UNAVAILABLE');
	assert.equal(provider.mock.callCount(),0);
	assert.deepEqual((await search()).matches.map((x: { id: number }) => x.id), [exact]);
	assert.equal(await count(),0);
	const embed = async (texts: string[]) => texts.map(text => vector(Number(text !== 'calendar invite')));
	assert.equal(await indexBatch(model.embeddingModel,embed),3);
	assert.equal(await indexBatch(model.embeddingModel,embed),0);
	const page = await search();
	assert.equal(page.retrieval,'hybrid');
	assert.deepEqual(page.matches.map((x: { id: number }) => x.id),[exact,similar]);
	assert.equal(page.hasMore,false);
	assert.equal(provider.mock.callCount(),2);
	assert.equal(await count(),3);
	await search(user,{beforeId:unrelated});
	assert.equal(provider.mock.callCount(),2);
	provider.mock.mockImplementation(async () => {throw Error('provider offline')});
	const fallback = await search();
	assert.equal(fallback.retrieval,'keyword-fallback');
	assert.deepEqual(fallback.matches.map((x: { id: number }) => x.id), [exact]);
	await Query('UPDATE message SET content=? WHERE id=?',['changed',similar]);
	await storeEmbedding(model.embeddingModel,{id:similar,content:'calendar invite'},vector(0));
	assert.equal(await count(),2);
	await Query('UPDATE message SET recalled_at=NOW() WHERE id=?',[exact]);
	assert.equal(await count(),1);
	assert.equal((await search()).matches.length,0);
	await Query('DELETE FROM message WHERE id=?',[unrelated]);
	assert.equal(await count(),0);
});

const { serverRequire, serverRoot: testServerRoot, repoRoot: testRepoRoot } = require("../../helpers/paths.cjs");
const assert = require('node:assert/strict');
const { spawn } = require('child_process');
const path = require('path');

const serverDir = testServerRoot;
const userId = process.env.POMELO_MCP_USER_ID || process.env.AGENT_TEST_USER_ID || '1';
const childEnv = Object.fromEntries(
	Object.entries({
		...process.env,
		POMELO_MCP_USER_ID: userId
	}).filter(([, value]) => value !== undefined)
);

const command = process.execPath;
const args = [path.join(serverDir, 'node_modules', 'ts-node', 'dist', 'bin.js'), '--files', 'src/mcp/pomelo-stdio.ts'];

const child = spawn(
	command,
	args,
	{
		cwd: serverDir,
		env: childEnv,
		stdio: ['pipe', 'pipe', 'pipe']
	}
);

let buffer = '';
const pending = new Map();

const send = (id, method, params) => {
	child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
	return new Promise((resolve, reject) => {
		pending.set(id, { resolve, reject });
		setTimeout(() => {
			if (pending.has(id)) {
				pending.delete(id);
				reject(new Error(`${method} timed out`));
			}
		}, 10000);
	});
};

const notify = (method, params) => {
	child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
};

child.stdout.on('data', chunk => {
	buffer += chunk.toString('utf8');
	let index;
	while ((index = buffer.indexOf('\n')) >= 0) {
		const raw = buffer.slice(0, index).trim();
		buffer = buffer.slice(index + 1);
		if (!raw) continue;
		let msg;
		try {
			msg = JSON.parse(raw);
		} catch {
			child.kill('SIGTERM');
			console.error('[mcp-test] Non-JSON data on stdout');
			process.exit(1);
		}
		assert.equal(msg.jsonrpc, '2.0');
		if (msg.id !== undefined && pending.has(msg.id)) {
			const { resolve, reject } = pending.get(msg.id);
			pending.delete(msg.id);
			if (msg.error) reject(new Error(JSON.stringify(msg.error)));
			else resolve(msg.result);
		}
	}
});

child.stderr.on('data', chunk => {
	process.stderr.write(chunk);
});

child.on('exit', code => {
	if (code && pending.size > 0) {
		for (const { reject } of pending.values()) {
			reject(new Error(`mcp server exited with code ${code}`));
		}
		pending.clear();
	}
});

(async () => {
	try {
		console.log(`[mcp-test] User id: ${userId}`);
		serverRequire('ts-node/register/transpile-only');
		const {initDatabase,closeDatabase}=require('../../../server/src/infrastructure/database');
		try {await initDatabase();}finally{await closeDatabase();}
		const init = await send(1, 'initialize', {
			protocolVersion: '2025-11-25',
			capabilities: {},
			clientInfo: {
				name: 'pomelo-mcp-test',
				version: '1.0.0'
			}
		});
		console.log(`[mcp-test] Initialized: ${init.serverInfo?.name || 'unknown'}`);
		notify('notifications/initialized', {});

		const list = await send(2, 'tools/list', {});
		const tools = list.tools || [];
		console.log(`[mcp-test] Tools: ${tools.map(item => item.name).join(', ')}`);
		assert.deepEqual(tools.map(t=>t.name).sort(), ['find_conversations','get_conversation_info','get_message_context','read_attachment','search_memory','search_messages','search_tasks']);
		if (tools.some(item => item.name === 'save_memory' || item.name === 'forget_memory')) {
			throw new Error('Unconfirmed memory write tool is exposed over stdio.');
		}

		const call = await send(3, 'tools/call', { name:'search_tasks',arguments:{limit:2} });
		assert.notEqual(call.isError,true);
		assert.ok(Array.isArray(call.structuredContent.tasks));
		const search = tools.find(item => item.name === 'search_messages');
		assert.equal(search.inputSchema.properties.query.minLength, 1);
		assert.ok(search.outputSchema);
		const invalid = await send(4, 'tools/call', { name: 'search_tasks', arguments: { limit: 1.5 } });
		assert.equal(invalid.isError, true);
		console.log('[mcp-test] Tool call result:');
		console.log('validated task output');
		child.kill('SIGTERM');
	} catch (err) {
		child.kill('SIGTERM');
		console.error(`[mcp-test] ${err.message}`);
		process.exit(1);
	}
})();

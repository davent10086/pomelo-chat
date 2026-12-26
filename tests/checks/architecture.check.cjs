const { serverRequire, serverRoot: testServerRoot } = require("../helpers/paths.cjs");
const fs = require('node:fs');
const path = require('node:path');
const ts = serverRequire('typescript');
const root = path.join(testServerRoot, 'src');
function sourcesAt(directory) {
	const sources = {};
	function scan(folder) {
		for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
			if (folder === directory && entry.name === 'generated') continue;
			const file = path.join(folder, entry.name);
			if (entry.isDirectory()) scan(file);
			else if (entry.name.endsWith('.ts'))
				sources[path.relative(directory, file).split(path.sep).join('/')] = fs.readFileSync(
					file,
					'utf8'
				);
		}
	}
	scan(directory);
	return sources;
}

const ownership = require('../../server/architecture/ownership.json');
const moduleOf = file => /^modules\/([^/]+)\//.exec(file)?.[1];
const exposed = file => /^modules\/[^/]+\/(public|contracts)(\/|$)/.test(file);
const adapter = file => moduleOf(file) === 'realtime' ||
	/^modules\/[^/]+\/transport\//.test(file) ||
	/(?:^|[/.])(?:http|socket|middleware|access-http|agent-http)\.ts$/.test(file);
const repository = file => /^modules\/[^/]+\/(?:repositories\/.+|(?:[^/]+\/)*(?:[^/]+[.])?repository)\.ts$/.test(file);
const readOnly = file => file.startsWith('read-models/') ||
	/^modules\/[^/]+\/(?:queries\/.+|.+\.query)\.ts$/.test(file);

function checkOwnership(tables, registry = ownership) {
	const owners = new Map(), errors = [];
	for (const [owner, names] of Object.entries(registry)) {
		for (const name of names) {
			if (owners.has(name)) errors.push('duplicate table owner: ' + name);
			if (!tables.has(name)) errors.push('unknown table in ownership registry: ' + name);
			owners.set(name, owner);
		}
	}
	for (const table of tables)
		if (!owners.has(table)) errors.push('table without owner: ' + table);
	return errors;
}

function schemaTables() {
	const dir = path.join(root, 'infrastructure/database');
	const tables = new Set();
	for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.sql'))) {
		const ddl = fs.readFileSync(path.join(dir, file), 'utf8');
		for (const m of ddl.matchAll(/\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"?public"?\.)?"?(\w+)"?/gi))
			tables.add(m[1]);
	}
	return tables;
}

function typeOnly(node) {
	if (ts.isExportDeclaration(node)) return node.isTypeOnly ||
		(node.exportClause && ts.isNamedExports(node.exportClause) &&
			node.exportClause.elements.length > 0 && node.exportClause.elements.every(e => e.isTypeOnly));
	const clause = node.importClause;
	return clause?.isTypeOnly || (!clause?.name && clause?.namedBindings && ts.isNamedImports(clause.namedBindings) &&
		clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every(e => e.isTypeOnly));
}

function checkImport(node, file, graph, errors) {
	const own = moduleOf(file);
	const specifier = node.moduleSpecifier.text;
	if (own && !adapter(file) && ['express', 'express-ws', 'ws'].includes(specifier))
		errors.push(file + ': transport dependency ' + specifier + ' in business code');
	if (!specifier.startsWith('.')) return;
	const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier)).replace(/\.(?:ts|js)$/, '');
	const other = moduleOf(target);
	if (own && !repository(file) && !readOnly(file)) {
		if (target === 'infrastructure/database') errors.push(file + ': pool access outside repository');
		if (target === 'infrastructure/prisma') errors.push(file + ': ORM access outside repository');
		if (target === 'infrastructure/database-query' && !typeOnly(node)) {
			const clause = node.importClause;
			const bindings = clause?.namedBindings;
			if (clause?.name || !bindings || !ts.isNamedImports(bindings) ||
				bindings.elements.some(e => !e.isTypeOnly && (e.propertyName || e.name).text !== 'withTransaction'))
				errors.push(file + ': direct SQL import outside repository');
		}
	}
	if (own && own !== 'realtime' && exposed(file) && adapter(target + '.ts'))
		errors.push(file + ': public API exports a transport adapter');
	if (/^(service|utils)\/|^model\/db$/.test(target))
		errors.push(file + ': legacy import ' + specifier);
	if (own && other && own !== other) {
		if (!exposed(target)) errors.push(file + ': imports internal file of ' + other + ': ' + specifier);
		if (!typeOnly(node)) graph.get(own).add(other);
	}
	if (/^(infrastructure|shared|read-models)\//.test(file) && /^(modules|service|utils|model|controller)\//.test(target))
		errors.push(file + ': lower layer depends on ' + target);
}

// Match DML inside CTEs too. Ignore comments, quoted values and ON CONFLICT DO UPDATE SET.
function checkSql(sql, file, errors) {
	const text = sql.replace(/'(?:''|[^'])*'|--[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
	if (!/^\s*(?:SELECT\b[\s\S]*\bFROM\b|WITH\b[\s\S]*\bAS\s*\(|INSERT(?:\s+IGNORE)?\s+INTO\b|UPDATE\b[\s\S]*\bSET\b|DELETE\s+FROM\b|TRUNCATE\b)/i.test(text)) return;
	if (!repository(file) && !readOnly(file)) errors.push(file + ': SQL outside repository/read model');
	const writes = /\b(?:INSERT(?:\s+IGNORE)?\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?!SET\b|OF\b|SKIP\b|NOWAIT\b)(?:ONLY\s+)?(?:"?\w+"?\s*\.\s*)?(?:"(\w+)"|(\w+))/gi;
	for (const match of text.replace(/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/gi, ' ').matchAll(writes)) {
		const name = match[1] || match[2].toLowerCase();
		if (readOnly(file)) errors.push(file + ': write in read model');
		else if (!ownership[moduleOf(file)]?.includes(name))
			errors.push(file + ': ' + moduleOf(file) + ' writes table owned elsewhere: ' + name);
	}
}

function checkCall(node, file, errors, checker) {
	const expr = node.expression;
	if (ts.isIdentifier(expr) && !repository(file) && !readOnly(file)) {
		const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
		if (decl && ts.isParameter(decl)) {
			const call = decl.parent.parent;
			const transaction = ts.isCallExpression(call) && ts.isIdentifier(call.expression) &&
				(call.expression.text === 'withTransaction' || checker.getSymbolAtLocation(call.expression)?.declarations?.some(
					d => ts.isImportSpecifier(d) && d.propertyName?.text === 'withTransaction'));
			if (transaction || decl.type?.getText() === 'SqlQuery') errors.push(file + ': SQL execution outside repository');
		}
	}
	if (!ts.isPropertyAccessExpression(expr)) return;
	const method = expr.name.text;
	if (readOnly(file) && /^\$executeRaw/.test(method)) errors.push(file + ': write in read model');
	if (!ts.isPropertyAccessExpression(expr.expression) ||
		!/^(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|delete|deleteMany|upsert)$/.test(method)) return;
	const model = expr.expression.name.text;
	const receiver = expr.expression.expression.getText();
	if (!Object.values(ownership).flat().includes(model) && !/^(db|prisma|tx|orm|client)$/.test(receiver)) return;
	if (readOnly(file)) errors.push(file + ': write in read model');
	else if (!ownership[moduleOf(file)]?.includes(model))
		errors.push(file + ': ' + moduleOf(file) + ' writes Prisma model owned elsewhere: ' + model);
	else if (!repository(file)) errors.push(file + ': ORM access outside repository');
}

function checkSources(sources, warnings = []) {
	const errors = [], graph = new Map();
	// Bind local symbols without loading project dependencies or consulting the filesystem.
	const files = new Map(Object.entries(sources).map(([file, text]) =>
		[file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)]));
	const options = { noResolve: true, noLib: true, types: [] };
	const host = ts.createCompilerHost(options);
	host.getSourceFile = file => files.get(file);
	const checker = ts.createProgram([...files.keys()], options, host).getTypeChecker();
	for (const [file, ast] of files) {
		const own = moduleOf(file);
		if (own && !graph.has(own)) graph.set(own, new Set());
		const lines = ast.getLineStarts().length - Number(ast.text.endsWith('\n'));
		if (own && lines > 500) warnings.push(file + ': review file size (' + lines + ' lines)');
		function visit(node) {
			if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
				node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
				checkImport(node, file, graph, errors);
			if (own || readOnly(file)) {
				if (ts.isCallExpression(node)) checkCall(node, file, errors, checker);
				if (ts.isStringLiteralLike(node)) checkSql(node.text, file, errors);
				if (ts.isTemplateExpression(node))
					checkSql(node.head.text + node.templateSpans.map(span => ' ? ' + span.literal.text).join(''), file, errors);
			}
			ts.forEachChild(node, visit);
		}
		visit(ast);
	}
	const visited = new Set(), stack = [];
	function visitModule(name) {
		if (stack.includes(name)) {
			errors.push('module cycle: ' + [...stack.slice(stack.indexOf(name)), name].join(' -> '));
			return;
		}
		if (visited.has(name)) return;
		visited.add(name);
		stack.push(name);
		for (const next of graph.get(name) || []) visitModule(next);
		stack.pop();
	}
	for (const name of graph.keys()) visitModule(name);
	return [...new Set(errors)];
}

function run() {
	const warnings = [];
	const errors = [...checkOwnership(schemaTables()), ...checkSources(sourcesAt(root), warnings)];
	for (const warning of warnings) console.warn('[architecture warning] ' + warning);
	if (errors.length) {
		console.error(errors.join('\n'));
		process.exitCode = 1;
	} else console.log('[architecture] module APIs, transport boundaries, SQL ownership and acyclic dependencies passed');
}
if (require.main === module) run();
module.exports = { checkSources, checkOwnership, run };

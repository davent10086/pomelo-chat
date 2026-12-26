import 'dotenv/config';
import { initDatabase, closeDatabase } from '../infrastructure/database';
import { indexBatch, vectorsEnabled } from '../modules/assistant/embeddings';

async function main() {
	if (!vectorsEnabled()) throw Error('Set AI_VECTOR_SEARCH=true first');
	await initDatabase();
	let total = 0;
	for (;;) {
		const count = await indexBatch();
		total += count;
		if (count < 10) break;
	}
	console.log('Indexed messages:', total);
}
main()
	.catch(error => {
		console.error(error.message);
		process.exitCode = 1;
	})
	.finally(closeDatabase);

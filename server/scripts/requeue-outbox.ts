import { config } from 'dotenv';
config({ quiet: true });
import { positiveId } from '../src/shared/validation';
import { requeueFailedOutbox } from '../src/modules/messaging/repository';
import { closeDatabase } from '../src/infrastructure/database';
const id = positiveId(process.argv[2]);
if (!id) throw new Error('Usage: pnpm outbox:retry <message_id>');
requeueFailedOutbox(id).then(result => {
  if (result.affectedRows !== 1) throw new Error('No failed pending message with that ID');
  console.log(`[outbox] message ${id} requeued; room ordering preserved`);
}).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(closeDatabase);

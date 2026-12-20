const role = process.env.POMELO_ROLE || 'all';
if (!['all', 'gateway', 'worker', 'assistant'].includes(role))
	throw new Error('POMELO_ROLE must be all, gateway, worker or assistant');

export const servesChat = role === 'all' || role === 'gateway';
export const servesAssistant = role === 'all' || role === 'assistant';
export const runsDelivery = role === 'all' || role === 'worker';

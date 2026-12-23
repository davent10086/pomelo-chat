import { z } from 'zod';

export const taskChangeSchema = z.object({
	id: z.number().int().positive().safe(),
	operation: z.enum(['edit', 'complete', 'reopen', 'delete']),
	title: z.string().trim().min(1).max(500).optional(),
	due: z.string().trim().max(255).optional(),
	assignee: z.string().trim().max(255).optional()
});
export const taskSnapshot = z.object({
	id: z.number().int().positive(),
	title: z.string(),
	due: z.string().nullable(),
	assignee: z.string().nullable(),
	status: z.enum(['open', 'completed'])
});
export type Snapshot = z.infer<typeof taskSnapshot>;

export function previewChange(current: Snapshot, raw: unknown) {
	const change = taskChangeSchema.parse(raw);
	if (change.id !== current.id) throw new Error('Task mismatch');
	const after =
		change.operation === 'delete'
			? null
			: change.operation === 'edit'
				? {
						...current,
						title: change.title ?? current.title,
						due: change.due === undefined ? current.due : change.due || null,
						assignee: change.assignee === undefined ? current.assignee : change.assignee || null
					}
				: { ...current, status: change.operation === 'complete' ? 'completed' : 'open' };
	if (
		after &&
		JSON.stringify(taskSnapshot.parse(after)) === JSON.stringify(taskSnapshot.parse(current))
	)
		throw new Error('No changes');
	return { before: current, after, operation: change.operation };
}

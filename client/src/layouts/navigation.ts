import { createContext, type ReactNode } from 'react';

export const NavigationMenu = createContext<ReactNode>(null);

export type Section = 'chat' | 'address-book' | 'files';

export function sectionFor(path: string): Section {
	if (path.endsWith('/address-book')) return 'address-book';
	if (path.endsWith('/files')) return 'files';
	return 'chat';
}

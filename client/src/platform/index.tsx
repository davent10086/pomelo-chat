import { createContext, useContext, type ReactNode } from 'react';

const PlatformContext = createContext<'web' | 'desktop'>('web');

export function PlatformProvider({ children }: { children: ReactNode }) {
	return (
		<PlatformContext.Provider value={window.pomeloDesktop ? 'desktop' : 'web'}>
			{children}
		</PlatformContext.Provider>
	);
}

export function usePlatform() {
	const platform = useContext(PlatformContext);
	return { platform, web: platform === 'web', desktop: platform === 'desktop' };
}

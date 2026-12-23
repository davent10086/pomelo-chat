import { ConfigProvider, theme } from 'antd';
import { createContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { themeTokens } from '@/shared/ui/theme';

const key = 'pomelo-desktop.appearance';
const darkTokens = themeTokens(true);
export const DesktopAppearance = createContext({ dark: false, toggle: (): void => undefined });

export function DesktopTheme({ children }: { children: ReactNode }) {
	const { pathname } = useLocation();
	const [enabled, setEnabled] = useState(() => {
		try {
			return localStorage.getItem(key) === 'dark';
		} catch {
			return false;
		}
	});
	const dark = enabled && pathname !== '/login' && pathname !== '/register';
	useEffect(() => {
		const sync = (event: StorageEvent) => {
			if (event.key === key) setEnabled(event.newValue === 'dark');
		};
		window.addEventListener('storage', sync);
		return () => window.removeEventListener('storage', sync);
	}, []);
	useLayoutEffect(() => {
		document.documentElement.classList.toggle('desktop-dark', dark);
		return () => document.documentElement.classList.remove('desktop-dark');
	}, [dark]);
	const toggle = () => {
		setEnabled(!enabled);
		try {
			localStorage.setItem(key, enabled ? 'light' : 'dark');
		} catch {
			/* Session only */
		}
	};
	return (
		<DesktopAppearance.Provider value={{ dark, toggle }}>
			<ConfigProvider
				theme={
					dark ? { algorithm: theme.darkAlgorithm, token: darkTokens } : { algorithm: theme.defaultAlgorithm }
				}
			>
				{children}
			</ConfigProvider>
		</DesktopAppearance.Provider>
	);
}

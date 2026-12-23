import { DesktopTheme } from './desktop/Appearance';
import { Fragment } from 'react';
import { themeTokens } from './shared/ui/theme';
import { PlatformProvider } from './platform';
import { App, ConfigProvider } from 'antd';
import zhCN from 'antd/es/locale/zh_CN';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';

import '@/assets/styles/global.less';
import '@/assets/styles/design.less';
import RouteRender from '@/router';
import { initializeDesktopSync } from '@/desktop/bridge';
import DesktopTitleBar from '@/desktop/TitleBar';
import DesktopServerSettings from '@/desktop/ServerSettings';

async function start() {
	await initializeDesktopSync();
	const Appearance = window.pomeloDesktop ? DesktopTheme : Fragment;
	ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
		<PlatformProvider>
			<BrowserRouter>
				<ConfigProvider
					theme={{
						token: {
							fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Microsoft YaHei', sans-serif",
							...themeTokens()
						}
					}}
					locale={zhCN}
				>
					<Appearance>
						<App>
							<DesktopTitleBar />
							<DesktopServerSettings>
								<RouteRender />
							</DesktopServerSettings>
						</App>
					</Appearance>
				</ConfigProvider>
			</BrowserRouter>
		</PlatformProvider>
	);
}
void start().catch(() => {
	document.getElementById('root')!.textContent = '桌面初始化失败，请关闭应用后重试。';
});

import { DesktopAppearance } from '@/desktop/Appearance';
import { useContext } from 'react';
import type { Section } from './navigation';
import { IconButton } from '@/shared/ui/IconButton';
import type { ReactNode } from 'react';
import {
	SkinOutlined,
	RobotOutlined,
	MessageOutlined,
	ContactsOutlined,
	FolderOutlined,
	LogoutOutlined
} from '@ant-design/icons';
import { Popover, Tooltip } from 'antd';
import { useNavigate } from 'react-router-dom';
import ImageLoad from '@/components/ImageLoad';
import useShowMessage from '@/hooks/useShowMessage';
import styles from './layout.module.less';

const sections = [
	{ section: 'chat', text: '聊天', glyph: <MessageOutlined /> },
	{ section: 'address-book', text: '通讯录', glyph: <ContactsOutlined /> },
	{ section: 'files', text: '聊天文件', glyph: <FolderOutlined /> }
] as const;

export function DesktopLayout({
	section,
	avatar,
	infoContent,
	confirmLogout,
	children
}: {
	section: Section;
	avatar: string;
	infoContent: ReactNode;
	confirmLogout: () => void;
	children: ReactNode;
}) {
	const navigate = useNavigate();
	const { dark, toggle } = useContext(DesktopAppearance);
	const showMessage = useShowMessage();
	return (
		<>
			<div className={styles.leftContainer}>
				<Popover content={infoContent} placement="rightTop" trigger={['hover', 'click']}>
					<button type="button" aria-label="个人设置" className={styles.avatar}>
						<ImageLoad src={avatar} />
					</button>
				</Popover>
				<div className={styles.iconList}>
					<ul>
						{sections.map(item => (
							<Tooltip key={item.text} placement="bottomLeft" title={item.text} arrow={false}>
								<button
									type="button"
									className={section === item.section ? styles.navSelected : undefined}
									aria-current={section === item.section ? 'page' : undefined}
									aria-label={item.text}
									onClick={() => navigate('/' + item.section)}
								>
									{item.glyph}
								</button>
							</Tooltip>
						))}
						<Tooltip title="打开独立 AI 助手" placement="right">
							<button
								type="button"
								aria-label="打开独立 AI 助手"
								className={styles.assistantLauncher}
								onClick={() =>
									void window.pomeloDesktop
										?.openAssistant()
										.catch(() => showMessage('warning', '助手尚未就绪，请稍后重试'))
								}
							>
								<RobotOutlined />
							</button>
						</Tooltip>
					</ul>
					<ul>
						<IconButton label={dark ? '切换浅色模式' : '切换深色模式'} onClick={toggle}>
							<SkinOutlined />
						</IconButton>
						<Tooltip placement="bottomLeft" title="退出登录" arrow={false}>
							<IconButton label="退出登录" onClick={confirmLogout}>
								<LogoutOutlined />
							</IconButton>
						</Tooltip>
					</ul>
				</div>
			</div>
			<div className={styles.rightContainer}>{children}</div>
		</>
	);
}

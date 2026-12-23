import { themeTokens } from '@/shared/ui/theme';
import { IconButton } from '@/shared/ui/IconButton';
import { NavigationMenu, type Section } from './navigation';
import { useEffect, useState, type ReactNode, type CSSProperties } from 'react';
import {
	PictureOutlined,
	ArrowLeftOutlined,
	ContactsOutlined,
	FolderOutlined,
	LogoutOutlined,
	MenuOutlined,
	SkinOutlined,
	UserOutlined
} from '@ant-design/icons';
import { ConfigProvider, Dropdown, theme, message } from 'antd';
import { useNavigate } from 'react-router-dom';
import './web.less';

const darkTokens = themeTokens(true);
const patterns = ['浅纹理', '纯色', '渐变'];
const modes = ['跟随系统', '浅色', '深色'];

export function WebLayout({
	section,
	openProfile,
	logout,
	children
}: {
	section: Section;
	openProfile: () => void;
	logout: () => void;
	children: ReactNode;
}) {
	const navigate = useNavigate();
	const [pattern, setPattern] = useState(() => localStorage.getItem('pomelo-web-wall') || patterns[0]);
	const [photo, setPhoto] = useState('');
	useEffect(
		() => () => {
			if (photo) URL.revokeObjectURL(photo);
		},
		[photo]
	);
	const choosePhoto = () => {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = 'image/png,image/jpeg,image/webp';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file) return;
			if (!input.accept.split(',').includes(file.type) || file.size > 8 * 1024 * 1024) {
				message.warning('请使用 8 MB 以内的 PNG、JPEG 或 WebP 图片');
				return;
			}
			const image = new Image();
			image.src = URL.createObjectURL(file);
			try {
				await image.decode();
				setPhoto(image.src);
			} catch {
				URL.revokeObjectURL(image.src);
				message.error('无法读取图片');
			}
		};
		input.click();
	};
	const [mode, setMode] = useState(() => localStorage.getItem('pomelo-web-theme') || modes[0]);
	const [systemDark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
	useEffect(() => {
		const media = matchMedia('(prefers-color-scheme: dark)');
		const change = () => setDark(media.matches);
		media.addEventListener('change', change);
		return () => media.removeEventListener('change', change);
	}, []);
	const dark = mode === '深色' || (mode === modes[0] && systemDark);
	const menu = (
		<Dropdown
			trigger={['click']}
			menu={{
				triggerSubMenuAction: 'click',
				items: [
					{
						key: 'profile',
						label: '个人设置',
						icon: <UserOutlined aria-hidden="true" />,
						onClick: openProfile
					},
					{
						key: 'contacts',
						label: '通讯录',
						icon: <ContactsOutlined aria-hidden="true" />,
						onClick: () => navigate('/address-book')
					},
					{
						key: 'files',
						label: '聊天文件',
						icon: <FolderOutlined aria-hidden="true" />,
						onClick: () => navigate('/files')
					},
					{
						key: 'theme',
						label: '外观 · ' + mode,
						icon: <SkinOutlined aria-hidden="true" />,
						children: modes.map(label => ({
							key: label,
							label,
							onClick: () => {
								setMode(label);
								localStorage.setItem('pomelo-web-theme', label);
							}
						}))
					},
					{
						key: 'wallpaper',
						label: '聊天背景 · ' + (photo ? '本地图片' : pattern),
						icon: <PictureOutlined aria-hidden="true" />,
						children: [
							...patterns.map(label => ({
								key: label,
								label,
								onClick: () => {
									setPhoto('');
									setPattern(label);
									localStorage.setItem('pomelo-web-wall', label);
								}
							})),
							{ key: 'upload', label: '本地图片（本次使用）', onClick: choosePhoto }
						]
					},
					{
						key: 'logout',
						label: '退出登录',
						danger: true,
						icon: <LogoutOutlined aria-hidden="true" />,
						onClick: logout
					}
				]
			}}
		>
			<IconButton className="webIcon" label="主菜单">
				<MenuOutlined />
			</IconButton>
		</Dropdown>
	);
	const chat = section === 'chat';
	return (
		<ConfigProvider
			theme={{
				algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
				token: { borderRadius: 10, ...(dark ? darkTokens : {}) }
			}}
		>
			<NavigationMenu.Provider value={menu}>
				<div
					className="pomeloSurface pomeloWeb"
					data-dark={dark}
					data-wall={photo ? 'photo' : pattern}
					style={photo ? ({ '--photo': 'url("' + photo + '")' } as CSSProperties) : undefined}
				>
					{!chat && (
						<nav>
							<IconButton className="webIcon" label="返回聊天" onClick={() => navigate('/chat')}>
								<ArrowLeftOutlined />
							</IconButton>
							{section === 'files' ? '聊天文件' : '通讯录'}
						</nav>
					)}
					<div className={chat ? 'webPage webChats' : 'webPage'}>{children}</div>
				</div>
			</NavigationMenu.Provider>
		</ConfigProvider>
	);
}

import { usePlatform } from '@/platform';
import { Checkbox, Form, Input, Button } from 'antd';
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';

import { handleLogin } from './api';
import styles from './index.module.less';
import { ILoginForm } from './type';

import { IUserInfo } from '@/components/ChangePerInfoModal/type';
import AccountRecovery from '@/components/AccountRecovery';
import useShowMessage from '@/hooks/useShowMessage';
import { HttpStatus } from '@/utils/constant';
import { encrypt, decryptLegacy } from '@/utils/encryption';
import { tokenStorage, userStorage } from '@/utils/storage';

/**
 * 记住用户信息
 * 
 * 将用户信息和认证令牌加密后存储到本地存储中，用于下次自动登录
 * 
 * @param info - 用户信息对象
 */
const rememberUser = async (info: IUserInfo) => {
	const userInfo = await encrypt(JSON.stringify(info));
	const authToken = await encrypt(tokenStorage.getItem());
	if (userInfo && authToken) {
		localStorage.setItem('userInfo', userInfo);
		localStorage.setItem('authToken', authToken);
	}
};

/**
 * 获取本地存储的用户信息
 * 
 * 从本地存储中获取并解密用户信息和认证令牌
 * 
 * @returns 解密后的用户信息和认证令牌，如果不存在则返回null
 */
const getUserInfo = async () => {
	const userInfo = localStorage.getItem('userInfo');
	const authToken = localStorage.getItem('authToken');
	if (userInfo && authToken) {
		try {
			const info = JSON.parse(await decryptLegacy(userInfo));
			const token = await decryptLegacy(authToken);
			return { info, token };
		} catch {
			localStorage.removeItem('userInfo');
			localStorage.removeItem('authToken');
			localStorage.removeItem('isRemember');
		}
	}
	return null;
};

/**
 * 登录页面组件
 * 
 * 提供用户登录功能，支持记住登录和忘记密码功能。
 * 用户可以通过表单输入用户名和密码进行登录，系统会验证用户身份并跳转到主页。
 * 
 * @returns 登录页面组件
 */
const Login = () => {
	const { web, desktop } = usePlatform();
	const showMessage = useShowMessage();
	const navigate = useNavigate();
	const { state } = useLocation();
	const [loading, setLoading] = useState(false);
	const [loginFormInstance] = Form.useForm<ILoginForm>();
	const [isRemember, setIsRemember] = useState(false);
	const [openForgetModal, setForgetModal] = useState(false);

	// 判断本地是否有用户信息，有且是相同的用户名则无需向后台发起请求，直接登录
	// 无则向后台发起请求，同时判断是否勾选了记住登录，勾选了则将用户信息存储到本地
	const handleSubmit = async (values: ILoginForm) => {
		const { username, password } = values;
		{
			setLoading(true);
			try {
				const params = {
					username,
					password
				};
				const res = await handleLogin(params);
				if (res.code === HttpStatus.SUCCESS && res.data) {
					showMessage('success', '登录成功');
					setLoading(false);
					tokenStorage.setItem(res.data.token);
					userStorage.setItem(res.data.info);
					// 判断是否勾选了记住登录
					if (window.pomeloDesktop) {
						const auth = { token: res.data.token, user: userStorage.getItem() };
						await window.pomeloDesktop.publishAuth(auth);
						try { await window.pomeloDesktop.rememberAuth(isRemember ? auth : null); }
						catch { showMessage('warning', '已登录，但无法加密保存登录状态；下次启动需重新登录。'); }
					} else if (isRemember) await rememberUser(res.data.info);
					navigate(state?.web && web ? '/web' : '/');
				} else {
					showMessage('error', res.message);
					setLoading(false);
				}
			} catch {
				showMessage('error', '登录失败，请重试');
				setLoading(false);
			}
		}
	};

	// 记住登录 -- 取消勾选则清除本地存储的用户信息
	const handleRemember = () => {
		const newIsRemember = !isRemember;
		setIsRemember(newIsRemember);
		if (desktop) {
			localStorage.setItem('pomelo-desktop.remember', String(newIsRemember));
			return;
		}
		localStorage.setItem('isRemember', JSON.stringify(newIsRemember));
		if (newIsRemember === false) {
			setIsRemember(false);
			localStorage.removeItem('userInfo');
			localStorage.removeItem('authToken');
		}
	};

	// 初始化时判断本地是否有记住登录，有则将信息填充到输入框中，同时将记住登录勾选上
	useEffect(() => {
		if (desktop) {
			setIsRemember(localStorage.getItem('pomelo-desktop.remember') === 'true');
			return;
		}
		getUserInfo().then(res => {
			if (res) {
				loginFormInstance.setFieldsValue({
					username: res.info.username,
					password: ''
				});
				setIsRemember(true);
			} else {
				setIsRemember(false);
			}
		}).catch(() => setIsRemember(false));
	}, [desktop, loginFormInstance]);

	// 控制修改密码的弹窗显隐
	const handleForgetModal = (visible: boolean) => {
		setForgetModal(visible);
	};

	return (
		<>
			<div className={styles.bgContainer}>
				<div className={styles.loginContainer}>
					<div className={styles.text}>
						<h2>欢迎登录</h2>
					</div>
					<Form name="loginForm" onFinish={handleSubmit} form={loginFormInstance}>
						<Form.Item name="username" rules={[{ required: true, message: '请输入用户名' }]}>
							<Input placeholder="请输入用户名" maxLength={255} />
						</Form.Item>
						<Form.Item name="password" rules={[{ required: true, message: '请输入密码' }]}>
							<Input type="password" placeholder="请输入密码" maxLength={255} />
						</Form.Item>
						<Form.Item>
							<div className={styles.login_tools}>
								<div className={styles.remenberTool}>
									<Checkbox onChange={handleRemember} checked={isRemember}>
										记住登录
									</Checkbox>
								</div>
								<button type="button"
									className={styles.forgetpasTool}
									onClick={() => {
										handleForgetModal(true);
									}}
								>
									忘记密码？
								</button>
							</div>
						</Form.Item>
						<Form.Item>
							<Button
								type="primary"
								className={styles.login_button}
								loading={loading}
								htmlType="submit"
							>
								登录
							</Button>
						</Form.Item>
					</Form>
					<div className={styles.link}>
						<Link to="/register"> 立即注册 </Link>
					</div>
				</div>
				{
					// 忘记密码弹窗
					openForgetModal && (
						<AccountRecovery open={openForgetModal} onClose={() => handleForgetModal(false)} />
					)
				}
			</div>
		</>
	);
};

export default Login;

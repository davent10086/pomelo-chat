import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { Dropdown, Input, type InputRef } from 'antd';
import { useState, useRef, useEffect } from 'react';

import styles from './index.module.less';

import AddFriendOrGroupModal from '@/components/AddFriendOrGroupModal';
import CreateGroupChatModal from '@/components/CreateGroupChatModal';

const SearchContainer = ({
	query,
	onSubmit,
	onSearchChange,
	placeholder = '搜索会话或联系人'
}: {
	query?: string;
	onSubmit?: () => void;
	onSearchChange?: (value: string) => void;
	placeholder?: string;
}) => {
	const search = useRef<InputRef>(null);
	const enabled = !!onSearchChange;
	useEffect(() => {
		if (!enabled) return;
		const focusSearch = (e: KeyboardEvent) => {
			if (
				e.defaultPrevented ||
				e.isComposing ||
				!(e.ctrlKey || e.metaKey) ||
				e.altKey ||
				e.key.toLowerCase() !== 'k'
			)
				return;
			const input = search.current?.input;
			if (
				!input?.getClientRects().length ||
				Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
					modal => modal.getClientRects().length
				)
			)
				return;
			e.preventDefault();
			input.focus();
			input.select();
		};
		window.addEventListener('keydown', focusSearch);
		return () => window.removeEventListener('keydown', focusSearch);
	}, [enabled]);
	const [openAddModal, setAddModal] = useState(false);
	const [openCreateModal, setCreateModal] = useState(false);

	// 控制添加好友 / 群聊的弹窗显隐
	const handleAddModal = (visible: boolean) => {
		setAddModal(visible);
	};
	// 控制创建群聊的弹窗显隐
	const handleCreateModal = (visible: boolean) => {
		setCreateModal(visible);
	};

	return (
		<>
			<div className={styles.searchContainer}>
				{onSearchChange && (
					<div className={styles.searchBox}>
						<Input
							ref={search}
							title="搜索 (Ctrl+K)"
							aria-keyshortcuts="Control+k Meta+k"
							onKeyDown={e => {
								if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
									e.stopPropagation();
									onSearchChange('');
								}
							}}
							size="small"
							aria-label={placeholder}
							placeholder={placeholder}
							prefix={<SearchOutlined />}
							allowClear
							value={query}
							onPressEnter={e => {
								if (!e.nativeEvent.isComposing) onSubmit?.();
							}}
							onChange={event => onSearchChange(event.target.value)}
						/>
					</div>
				)}
				<Dropdown
					trigger={['click']}
					menu={{
						items: [
							{ key: 'add', label: '加好友/加群', onClick: () => handleAddModal(true) },
							{ key: 'create', label: '创建群聊', onClick: () => handleCreateModal(true) }
						]
					}}
				>
					<button type="button" className={styles.addBox} aria-label="添加好友或群聊">
						<PlusOutlined />
					</button>
				</Dropdown>
			</div>
			{
				// 添加好友或群聊弹窗
				openAddModal && <AddFriendOrGroupModal openmodal={openAddModal} handleModal={handleAddModal} />
			}
			{
				// 创建群聊弹窗
				openCreateModal && (
					<CreateGroupChatModal openmodal={openCreateModal} handleModal={handleCreateModal} type={'create'} />
				)
			}
		</>
	);
};

export default SearchContainer;

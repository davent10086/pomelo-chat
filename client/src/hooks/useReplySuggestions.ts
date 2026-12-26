import { useCallback, useEffect, useRef, useState } from 'react';
import type { IMessageItem } from '@/components/MessageShow/type';
import { requestReplySuggestions } from '@/utils/assistant';

export function useReplySuggestions(
	messages: IMessageItem[],
	{
		scope,
		count = 5,
		maxLength = 50,
		debounceMs
	}: {
		scope: string;
		count?: number;
		maxLength?: number;
		debounceMs?: number;
	}
) {
	const [suggestions, setSuggestions] = useState<string[]>([]);
	const [loading, setLoading] = useState(false);
	const current = useRef<AbortController>();
	const latest = useRef(messages);
	latest.current = messages;
	const cancel = useCallback(() => {
		current.current?.abort();
		current.current = undefined;
		setSuggestions([]);
		setLoading(false);
	}, []);
	useEffect(() => {
		cancel();
		return () => {
			current.current?.abort();
			current.current = undefined;
		};
	}, [scope, cancel]);
	const refresh = useCallback(
		async (prefix = '') => {
			current.current?.abort();
			const controller = new AbortController();
			current.current = controller;
			const context = latest.current
				.slice(-12)
				.map(item => `${item.sender_name || '用户'}: ${item.content || ''}`)
				.join('\n');
			setLoading(true);
			setSuggestions([]);
			try {
				const items = await requestReplySuggestions(
					`根据最近对话，提供最多${count}条简短中文回复建议，每条不超过${maxLength}字，放入 replySuggestions 字段。当前输入片段：${prefix.slice(-6000)}`,
					context,
					controller.signal
				);
				if (current.current !== controller || controller.signal.aborted) return [];
				const result = items.slice(0, count);
				setSuggestions(result);
				return result;
			} catch {
				return [];
			} finally {
				if (current.current === controller) {
					current.current = undefined;
					setLoading(false);
				}
			}
		},
		[count, maxLength]
	);
	useEffect(() => {
		if (debounceMs === undefined || !messages.length) return;
		cancel();
		const timer = setTimeout(() => {
			void refresh();
		}, debounceMs);
		return () => clearTimeout(timer);
	}, [scope, messages.length, debounceMs, refresh, cancel]);
	return { suggestions, loading, refresh, cancel };
}

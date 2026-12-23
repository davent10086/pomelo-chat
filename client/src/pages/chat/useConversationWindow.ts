import { useLayoutEffect, useRef, useState } from 'react';

// Rows have a fixed outer height. Keep a buffer for scrolling and tab navigation.
export function useConversationWindow(count: number, rowHeight: number, resetKey: string) {
	const list = useRef<HTMLDivElement>(null);
	const [range, setRange] = useState({ start: 0, end: 30 });
	const enabled = count > 80;
	useLayoutEffect(() => {
		const element = list.current;
		if (element) element.scrollTop = 0;
	}, [resetKey]);
	useLayoutEffect(() => {
		const element = list.current;
		if (!enabled || !element) return;
		const update = () => {
			const start = Math.max(0, Math.floor(element.scrollTop / rowHeight) - 8);
			const end = Math.ceil((element.scrollTop + element.clientHeight) / rowHeight) + 8;
			setRange(old => (old.start === start && old.end === end ? old : { start, end }));
		};
		const observer = new ResizeObserver(update);
		observer.observe(element);
		element.addEventListener('scroll', update);
		update();
		return () => {
			observer.disconnect();
			element.removeEventListener('scroll', update);
		};
	}, [enabled, rowHeight, resetKey, count]);
	const start = enabled ? Math.min(range.start, count - 1) : 0;
	const end = enabled ? Math.min(count, range.end) : count;
	return { list, start, end, before: start * rowHeight, after: (count - end) * rowHeight };
}

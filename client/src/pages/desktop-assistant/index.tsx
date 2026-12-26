import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import type { DesktopSnapshot } from '@/desktop/bridge';
import { AssistantMotion, type MotionPhase } from '@/desktop/motion';
import { sessionStorageKey } from '@/utils/storage';
import AssistantWorkspace from '@/features/assistant/AssistantWorkspace';
import './style.less';

export default function DesktopAssistant() {
	const bridge = window.pomeloDesktop;
	const [snapshot, setSnapshot] = useState<DesktopSnapshot>({ revision: -1, auth: null, chat: null });
	const [phase, setPhase] = useState<MotionPhase>('collapsed');
	const [ready, setReady] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [unread, setUnread] = useState(false);
	const [windowError, setWindowError] = useState('');
	const panel = useRef<HTMLDivElement>(null);
	const reduced = useRef(false);
	const animation = useRef<Animation>();
	const motion = useRef<AssistantMotion>();
	const revision = useRef(-1);
	const authToken = useRef('');
	const authIdentity = useRef('');
	const pointer = useRef<{ x: number; y: number; distance: number; moved: boolean }>();
	if (!motion.current && bridge) motion.current = new AssistantMotion({
		resize: async (expanded, ticket) => {
			const bounds = await bridge.resizeAssistant(expanded, ticket, authToken.current);
			if (panel.current) panel.current.style.transformOrigin = bounds.origin;
		},
		phase: setPhase,
		error: () => setWindowError('窗口动画未完成，请再次点击。'),
		animate: expanded => {
			animation.current?.cancel();
			const element = panel.current;
			if (!element) return { finished: Promise.resolve(), cancel: () => undefined };
			const hidden = reduced.current ? { opacity: 0 } : { opacity: 0, transform: 'translateX(-12px)' };
			const visible = { opacity: 1, transform: 'translateX(0)' };
			const next = element.animate(expanded ? [hidden, visible] : [visible, hidden], {
				duration: reduced.current ? 80 : expanded ? 240 : 180, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'both'
			});
			animation.current = next;
			return { finished: next.finished.then(() => undefined), cancel: () => next.cancel() };
		}
	});
	useLayoutEffect(() => {
		document.documentElement.classList.add('desktop-assistant-surface');
		return () => document.documentElement.classList.remove('desktop-assistant-surface');
	}, []);
	useEffect(() => {
		const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
		const update = () => { reduced.current = preference.matches; };
		update(); preference.addEventListener('change', update);
		return () => preference.removeEventListener('change', update);
	}, []);
	useEffect(() => {
		if (!bridge) return;
		let disposed = false;
		const apply = (value: DesktopSnapshot) => {
			if (disposed || value.revision <= revision.current) return;
			revision.current = value.revision;
			const identity = value.auth ? `${value.auth.user.id}:${value.auth.token}` : '';
			if (authIdentity.current !== identity) {
				motion.current?.reset(); setUnread(false); setWindowError('');
				authToken.current = value.auth?.token || '';
				authIdentity.current = identity;
			}
			if (value.auth) {
				sessionStorage.setItem(`${sessionStorageKey}authToken`, JSON.stringify(value.auth.token));
				sessionStorage.setItem(`${sessionStorageKey}userInfo`, JSON.stringify(value.auth.user));
			} else {
				sessionStorage.removeItem(`${sessionStorageKey}authToken`);
				sessionStorage.removeItem(`${sessionStorageKey}userInfo`);
			}
			setSnapshot(value); setReady(true);
		};
		const unsubscribe = bridge.subscribe(apply);
		void bridge.getSnapshot().then(apply).catch(() => setWindowError('无法连接桌面主进程'));
		return () => { disposed = true; unsubscribe(); motion.current?.reset(); };
	}, [bridge]);
	useEffect(() => bridge?.onOpenAssistant(async () => {
		if (!authToken.current || !motion.current) return;
		setUnread(false);
		setWindowError('');
		if (!motion.current.targetExpanded) await motion.current.setExpanded(true);
		panel.current?.querySelector<HTMLTextAreaElement>('.assistant-composer textarea')?.focus();
	}), [bridge]);
	const expanded = phase !== 'collapsed';
	const toggle = () => {
		if (!motion.current || pointer.current?.moved) return;
		const next = !motion.current.targetExpanded;
		if (next) setUnread(false);
		setWindowError('');
		void motion.current.setExpanded(next);
	};
	const beginDrag = (event: PointerEvent<HTMLElement>) => {
		if (event.button !== 0 || (event.target as HTMLElement).closest('button:not(.assistant-ball)')) return;
		pointer.current = { x: event.screenX, y: event.screenY, distance: 0, moved: false };
		event.currentTarget.setPointerCapture(event.pointerId);
	};
	const moveDrag = (event: PointerEvent<HTMLElement>) => {
		const previous = pointer.current;
		if (!previous) return;
		const dx = event.screenX - previous.x, dy = event.screenY - previous.y;
		previous.distance += Math.abs(dx) + Math.abs(dy);
		if (previous.distance > 4) { previous.moved = true; setDragging(true); bridge?.dragAssistant(dx, dy); }
		previous.x = event.screenX; previous.y = event.screenY;
	};
	const endDrag = (event: PointerEvent<HTMLElement>) => {
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
		setDragging(false);
		// Preserve the moved flag until the click event has been dispatched.
		setTimeout(() => { pointer.current = undefined; }, 0);
	};
	if (!bridge) return <div className="assistant-unavailable">请通过 pnpm dev:desktop 打开桌面助手。</div>;
	if (!ready || !snapshot.auth) return null;
	return <div className={`assistant-root ${dragging ? 'is-dragging' : ''}`} data-phase={phase}>
		{phase === 'collapsed' && <div className="assistant-ball-wrap">
			<button type="button" onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={endDrag}
			onPointerCancel={endDrag} onClick={toggle} className={`assistant-ball ${unread ? 'has-unread' : ''}`} title={windowError || '展开 AI 助手'} aria-label="展开 AI 助手">
				<img src="/ai-assistant.svg" alt="" draggable={false} /><strong>AI</strong><span className="assistant-tab-arrow">‹</span>{unread && <span className="unread-dot" />}
			</button>
		</div>}
		<div className="assistant-panel" ref={panel} aria-hidden={!expanded} style={{ visibility: expanded ? 'visible' : 'hidden' }}>
			<header onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
				<div><img src="/ai-assistant.svg" alt="" draggable={false} /><span>柚子助手</span></div>
				<button aria-label="折叠 AI 助手" title="折叠" onClick={toggle}>›</button>
			</header>
			{windowError && <div role="alert" className="assistant-window-error">{windowError}</div>}
			<AssistantWorkspace key={`${snapshot.auth.user.id}:${snapshot.auth.token}`} user={snapshot.auth.user} chat={snapshot.chat} expanded={expanded}
				onComplete={() => { if (!motion.current?.targetExpanded) setUnread(true); }} />
		</div>
	</div>;
}

import { lazy, Suspense } from 'react';
import type { ICallModalProps } from '@/components/AudioModal/type';

const Audio = lazy(() => import('@/components/AudioModal'));
const Video = lazy(() => import('@/components/VideoModal'));

export function CallModal({ video, ...props }: ICallModalProps & { video?: boolean }) {
	const Dialog = video ? Video : Audio;
	return (
		<Suspense fallback={<div role="status">正在加载通话…</div>}>
			<Dialog {...props} />
		</Suspense>
	);
}

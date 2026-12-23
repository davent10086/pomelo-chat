interface Props {
	label: string;
	className: string;
	width: number;
	min: number;
	max: number;
	onResize: (width: number) => void;
}

export function PaneResizer({ label, className, width, min, max, onResize }: Props) {
	const resize = (value: number) => onResize(Math.min(max, Math.max(min, value)));
	return (
		<div
			className={className}
			role="separator"
			aria-label={label}
			aria-orientation="vertical"
			tabIndex={0}
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={width}
			onPointerDown={e => e.currentTarget.setPointerCapture(e.pointerId)}
			onPointerMove={e => {
				const pane = e.currentTarget.parentElement;
				if (pane && e.currentTarget.hasPointerCapture(e.pointerId))
					resize(e.clientX - pane.getBoundingClientRect().left);
			}}
			onKeyDown={e => {
				if (e.key === 'ArrowRight') resize(width + 10);
				else if (e.key === 'ArrowLeft') resize(width - 10);
				else if (e.key === 'Home') resize(min);
				else if (e.key === 'End') resize(max);
				else return;
				e.preventDefault();
			}}
		/>
	);
}

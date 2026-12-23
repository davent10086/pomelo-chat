import { forwardRef, type ButtonHTMLAttributes } from 'react';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> & { label: string };

export const IconButton = forwardRef<HTMLButtonElement, Props>(function IconButton(
	{ label, title = label, ...props },
	ref
) {
	return <button ref={ref} type="button" aria-label={label} title={title} {...props} />;
});

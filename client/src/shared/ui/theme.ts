// Ant Design portals render outside the layout, so resolve the root palette explicitly.
export function themeTokens(dark = false) {
	const palette = getComputedStyle(document.documentElement);
	const color = (name: string) => palette.getPropertyValue('--' + name).trim();
	const tone = (name: string) => color(dark ? 'dark-' + name : name);
	return {
		colorPrimary: color('primary'),
		colorInfo: color('primary'),
		colorSuccess: color('success'),
		colorText: tone('ink'),
		colorTextSecondary: tone('muted'),
		colorBgContainer: tone('surface'),
		colorBgElevated: tone('surface'),
		colorBgLayout: tone('soft'),
		colorBorder: color(dark ? 'dark-border' : 'line'),
		colorBorderSecondary: color(dark ? 'dark-line' : 'line-subtle')
	};
}

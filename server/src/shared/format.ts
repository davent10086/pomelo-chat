// 文件大小转换
export const formatBytes = (bytes: number, decimals = 2): string => {
	if (!Number.isFinite(bytes) || bytes <= 0) return '0B';

	const k = 1024;
	const dm = decimals < 0 ? 0 : decimals;
	const sizes = ['B', 'K', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y'];
	const i = Math.floor(Math.log(bytes) / Math.log(k));

	return Number.parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + sizes[i];
};

// 时间转换
export const formatDate = (timestamp: number | string | Date): string => {
	const utcDate = new Date(timestamp);
	return utcDate.toLocaleString('zh-CN', {
		timeZone: 'Asia/Shanghai',
		dateStyle: 'full',
		timeStyle: 'medium',
		hourCycle: 'h24'
	});
};

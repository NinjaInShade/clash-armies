import { formatDistanceToNow } from 'date-fns/formatDistanceToNow';
import { DAY, HOUR, MINUTE, SECOND } from '#shared/utils.ts';

const SPAN_UNITS = [
	['d', DAY],
	['h', HOUR],
	['m', MINUTE],
	['s', SECOND],
] as const;

const numberFormat = new Intl.NumberFormat('en-GB');
const compactNumberFormat = new Intl.NumberFormat('en-GB', { notation: 'compact' });
const dateTimeFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * e.g. "12,345"
 */
export function formatNumber(value: number) {
	return numberFormat.format(value);
}

/**
 * A number shortened to its rough size, e.g. "950", "1.2k" or "12k"
 */
export function formatCompactNumber(value: number) {
	return compactNumberFormat.format(value);
}

/**
 * e.g. "78%", or "-" without a total
 */
export function formatPercent(count: number, total: number) {
	return total > 0 ? `${Math.round((count / total) * 100)}%` : '-';
}

/**
 * A 0-1 share as a percentage, e.g. "5.2%", "12%"
 */
export function formatShare(share: number) {
	const percent = share * 100;
	return `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
}

/**
 * e.g. "1.5 GB"
 */
export function formatBytes(bytes: number) {
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

/**
 * A length of time in its largest unit and the one after it, e.g. "2h 10m", "3d 0h" or "45s".
 */
export function formatTimespan(ms: number) {
	const total = Math.max(0, ms);
	const first = SPAN_UNITS.findIndex(([, size]) => total >= size);
	if (first === -1) {
		return '0s';
	}
	return SPAN_UNITS.slice(first, first + 2)
		.map(([unit, size], i) => {
			const rest = i === 0 ? total : total % SPAN_UNITS[first][1];
			return `${Math.floor(rest / size)}${unit}`;
		})
		.join(' ');
}

/**
 * The word to use for `count` of something, e.g. "player" for 1 or "players" for 2.
 */
export function pluralize(count: number, singular: string, plural = `${singular}s`) {
	return count === 1 ? singular : plural;
}

/**
 * A count with the word for it, e.g. "1 player" or "12,345 players".
 */
export function formatCount(count: number, singular: string, plural?: string) {
	return `${formatNumber(count)} ${pluralize(count, singular, plural)}`;
}

/**
 * A count shortened to its rough size, with the word for it, e.g. "1 player" or "12k players".
 */
export function formatCompactCount(count: number, singular: string, plural?: string) {
	return `${formatCompactNumber(count)} ${pluralize(count, singular, plural)}`;
}

/**
 * A time, in the viewer's time zone, e.g. "24 Oct 2026, 14:05".
 *
 * NOTE: only for pages rendered in the browser, as the server's time zone would differ.
 */
export function formatTime(time: Date | number) {
	return dateTimeFormat.format(time);
}

/**
 * A UTC day, e.g. "Sat, 24 Oct"
 */
export function formatDay(time: Date | number) {
	return dayFormat.format(time);
}

/**
 * A UTC date, e.g. "24 Oct 2026"
 */
export function formatDate(time: Date | number) {
	return dateFormat.format(time);
}

/**
 * A UTC month, e.g. "October 2026"
 */
export function formatMonth(time: Date | number) {
	return monthFormat.format(time);
}

/**
 * Roughly how long ago a time was, in words, e.g. "about 2 hours ago".
 */
export function formatTimeAgo(time: Date | number) {
	return formatDistanceToNow(time, { addSuffix: true });
}

/**
 * Exactly how long ago or until a time, e.g. "2h 10m ago" or "in 5m".
 */
export function formatTimeFromNow(time: Date | number, now = Date.now()) {
	const ms = +time;
	const span = formatTimespan(Math.abs(now - ms));
	return ms <= now ? `${span} ago` : `in ${span}`;
}

/*
 * Formatting for live meta stats.
 */

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** e.g. "78%", or "-" without a total */
export function formatPercent(count: number, total: number) {
	return total > 0 ? `${Math.round((count / total) * 100)}%` : '-';
}

/** e.g. "24 Oct 2026" */
export function formatDate(date: Date) {
	return dateFormat.format(date);
}

/** e.g. "2m 31s" */
export function formatSeconds(seconds: number) {
	const rounded = Math.round(seconds);
	const minutes = Math.floor(rounded / 60);
	return minutes ? `${minutes}m ${rounded % 60}s` : `${rounded}s`;
}

export function formatCount(count: number) {
	return count.toLocaleString('en-GB');
}

/** A choice's title, from its key (see `LiveMetaChoice`), e.g. "Barbarian King equipment" */
export function choiceTitle(key: string) {
	const [kind, hero] = key.split(':');
	switch (kind) {
		case 'troops':
			return 'Support troops';
		case 'heroes':
			return 'Heroes';
		case 'spells':
			return 'Spells';
		case 'equipment':
			return `${hero} equipment`;
		case 'pet':
			return `${hero} pet`;
		case 'siege':
			return 'Siege machine';
		case 'clanCastle':
			return 'Clan castle troops';
		case 'clanCastleSpells':
			return 'Clan castle spells';
		default:
			return key;
	}
}

/**
 * A key:value of which regular troop corresponds to the super version.
 * This is required as some don't just have "Super" prefixed, e.g. "Rocket Balloon" -> "Balloon".
 */
export const SUPER_TO_REGULAR: Record<string, string> = {
	'Super Barbarian': 'Barbarian',
	'Super Archer': 'Archer',
	'Sneaky Goblin': 'Goblin',
	'Super Wall Breaker': 'Wall Breaker',
	'Super Giant': 'Giant',
	'Rocket Balloon': 'Balloon',
	'Super Wizard': 'Wizard',
	'Super Dragon': 'Dragon',
	'Inferno Dragon': 'Baby Dragon',
	'Super Minion': 'Minion',
	'Super Valkyrie': 'Valkyrie',
	'Super Witch': 'Witch',
	'Ice Hound': 'Lava Hound',
	'Super Bowler': 'Bowler',
	'Super Miner': 'Miner',
	'Super Hog Rider': 'Hog Rider',
	'Super Yeti': 'Yeti',
};

/**
 * Path of a paginated list's canonical URL, from the path of its unpaginated page (e.g. "/armies") and the current query params.
 *
 * Page 2+ of the *unfiltered* list gets a self-referencing canonical so crawlers index the
 * armies only reachable there, instead of treating every page as a duplicate of page 1.
 *
 * Filtered views collapse to the plain list entirely, page number included - keeping `?page=2` on a filtered
 * view would point at a real URL holding a different set of armies, which feels worse than not paginating at all.
 */
export function paginatedCanonical(path: string, params: Pick<URLSearchParams, 'keys' | 'get'>): string {
	const isFiltered = Array.from(params.keys()).some((key) => key !== 'page');
	if (isFiltered) {
		return path;
	}
	const parsed = Number(params.get('page'));
	return Number.isInteger(parsed) && parsed > 1 ? `${path}?page=${parsed}` : path;
}

export const ARMY_EDIT_FILLER = 14;
export const HOLD_ADD_SPEED = 150;
export const HOLD_REMOVE_SPEED = 150;
export const SECOND = 1000;
export const MINUTE = SECOND * 60;
export const HOUR = MINUTE * 60;
export const DAY = HOUR * 24;
export const WEEK = DAY * 7;
export const YEAR = DAY * 365;

export const KiB = 1024;
export const MiB = KiB * 1024;

/**
 * Formats a duration for display, in its largest whole unit (rounded up).
 *
 * Currently only supports minutes, seconds, and milliseconds.
 *
 * @example "3m"
 * @example "12s"
 * @example "250ms"
 */
export function formatDuration(ms: number) {
	if (ms >= MINUTE) {
		return `${Math.ceil(ms / MINUTE)}m`;
	} else if (ms >= SECOND) {
		return `${Math.ceil(ms / SECOND)}s`;
	} else {
		return `${Math.ceil(ms)}ms`;
	}
}

/**
 * Should match banner file names (without extension) in lib/assets/banners/*
 */
export const BANNERS = [
	'fire-and-ice',
	'samurai',
	'dark-days',
	'bridge',
	'fire-warden',
	'gold-statues',
	'goblin-fight',
	'clan-capital-2',
	'clashiversary',
	'th-16',
	'books-of-clash',
	'chess',
	'clan-capital',
	'dark-ages-2',
	'dark-ages',
	'halloween',
	'lunar-new-year',
	'lunar-new-year-2',
	'monument',
	'space',
	'summer',
	'valentines',
	'christmas',
	'christmas-2',
	'christmas-3',
	'clashiversary-2',
	'clashiversary-3',
	'colorfest',
	'egypt',
	'goblin-gold',
	'halloween-2',
	'hammer-jam',
	'north',
	'queen-art',
	'temple',
	'th-15',
	'wild-west',
] as const;

export const ARMY_TAGS = ['CWL/War', 'Legends League', 'Farming', 'Beginner Friendly', 'Spam'] as const;
export type ArmyTag = (typeof ARMY_TAGS)[number];
/**
 * Short, URL-safe codes for `ARMY_TAGS`, so the `tags` filter query param stays clean,
 * preventing having to percent encode the spaces/slash in the full labels, which is ugly.
 */
export const ARMY_TAG_CODES: Record<ArmyTag, string> = {
	'CWL/War': 'CWL',
	'Legends League': 'Legends',
	Farming: 'Farming',
	'Beginner Friendly': 'Beginner',
	Spam: 'Spam',
};
export const ARMY_TAGS_BY_CODE = Object.fromEntries<ArmyTag>(Object.entries(ARMY_TAG_CODES).map(([tag, code]) => [code, tag as ArmyTag]));

export const USER_MAX_ARMIES = 100;
export const VALID_UNIT_HOME = ['armyCamp', 'clanCastle'] as const;
export const GUIDE_TEXT_CHAR_LIMIT = 3_000;
export const YOUTUBE_URL_REGEX =
	/^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/watch\?(?=.*v=([\w-]{11}))\S*|(?:www\.|m\.)?youtube\.com\/shorts\/([\w-]{11})(?:\?\S*)?|youtu\.be\/([\w-]{11})(?:\?\S*)?)$/;
export const MAX_COMMENT_LENGTH = 2_000;
export const MAX_ARMY_TAGS = 3;
/** Max length of the `search` army list filter */
export const MAX_FILTER_SEARCH_LENGTH = 50;
/** Max number of units that can be picked at once for the `units` army list filter (generously high) */
export const MAX_FILTER_UNITS = 50;
/**
 * Max number of equipments that can be picked at once for the `equipments` army list filter.
 * Max 4 heroes * 2 equipments each - an army can never have more, so matching more would match nothing.
 */
export const MAX_FILTER_EQUIPMENTS = 8;
/**
 * Max number of pets that can be picked at once for the `pets` army list filter.
 * Max 4 heroes * 1 pet each - an army can never have more, so matching more would match nothing.
 */
export const MAX_FILTER_PETS = 4;
/** How many armies are shown per page in a paginated army list */
export const ARMIES_PAGE_SIZE = 20;
/** At which town hall players can start ranked attacks */
export const MIN_RANKED_TOWN_HALL = 7;

/** The kind of unit each unit page URL segment lists armies for, e.g. `/armies/troops/{slug}` */
export const UNIT_PAGE_TYPES = { heroes: 'hero', troops: 'troop', spells: 'spell', sieges: 'siege', equipment: 'equipment', pets: 'pet' } as const;
export type UnitPageSegment = keyof typeof UNIT_PAGE_TYPES;
export type UnitPageType = (typeof UNIT_PAGE_TYPES)[UnitPageSegment];

// Values of `army_metrics.name`
export const PAGE_VIEW_METRIC = 'page-view';
export const COPY_LINK_CLICK_METRIC = 'copy-link-click';
export const OPEN_LINK_CLICK_METRIC = 'open-link-click';

/**
 * How many players a town hall tracks, from the battle collector's `townHallQuotas`.
 *
 * A town hall newer than every town hall with a quota takes the newest quota (e.g. a new town hall before its quota is set).
 */
export function townHallQuota(quotas: Record<number, number>, townHall: number) {
	const own = quotas[townHall];
	if (own !== undefined) {
		return own;
	}
	const newest = Math.max(...Object.keys(quotas).map(Number));
	return townHall > newest ? (quotas[newest] ?? 0) : 0;
}

/**
 * Encode a unit name for clean use in the browser URL.
 * The unit here can also be a hero/equipment/pet name.
 */
export function encodeUnitName(name: string) {
	if (name.includes('P.E.K.K.A')) {
		// NOTE: pekka is a special case (also part of other names, e.g. "P.E.K.K.A Titan Squad")
		name = name.replaceAll('P.E.K.K.A', 'pekka');
	}
	return name.replaceAll(' ', '-').toLowerCase();
}

export function debounce<F extends (...args: Parameters<F>) => ReturnType<F>>(fn: F, ms: number) {
	let timeoutId: ReturnType<typeof setTimeout>;

	const debounced = function (this: unknown, ...args: Parameters<F>) {
		clearTimeout(timeoutId);
		timeoutId = setTimeout(() => {
			fn.apply(this, args);
		}, ms);
	};

	/**
	 * Drops any call that's still waiting to fire.
	 */
	debounced.cancel = function () {
		clearTimeout(timeoutId);
	};

	return debounced;
}

import type { LiveMetaArmyStats, LiveMetaListingStats } from '#models/Army.svelte.ts';
import { formatCompactCount, formatCount } from '#shared/format.ts';

/**
 * The text of a page's meta tags.
 */
export type PageMetaText = {
	/** The page's title (NOTE: a "ClashArmies • " prefix is added automatically) */
	title?: string;
	/** The meta description */
	description?: string;
	/**
	 * Title for link previews (Open Graph).
	 *
	 * @default title, without the prefix
	 */
	ogTitle?: string;
	/**
	 * Description for link previews (Open Graph).
	 *
	 * @default description
	 */
	ogDescription?: string;
};

/** An army page's, which builds its description too */
export type ArmyPageMeta = Required<Pick<PageMetaText, 'description' | 'ogDescription'>>;

/** Only the link preview's, i.e. the page keeps its own description */
export type LinkPreviewMeta = Required<Pick<PageMetaText, 'ogTitle' | 'ogDescription'>>;

/** What an army's page meta needs about the army itself */
export type PageMetaArmy = {
	townHall: number;
	hasGuide: boolean;
	videoGuides: number;
};

/** An army leading a listing, i.e. its first */
export type ListingLeader = { name: string; townHall: number; listingStats: Pick<LiveMetaListingStats, 'threeStarRate' | 'legendLeague'> };

/**
 * A live meta (API) army's page meta.
 *
 * @param stats null if it has none (e.g. no longer has any battles in the window)
 */
export function liveMetaArmyPageMeta(army: PageMetaArmy, stats: LiveMetaArmyStats | null): ArmyPageMeta {
	if (!stats || stats.battles <= 0) {
		return armyPageMeta(`${strategy(army)}. ${fullArmy(army)}`);
	}

	const rate = percent(stats.threeStars / stats.battles);
	let performance = `${strategy(army)} with a ${rate}% 3-star rate${stats.legendLeague ? ' in Legend League' : ''}`;
	if (stats.townHallThreeStarRate !== null) {
		const average = percent(stats.townHallThreeStarRate);
		if (rate > average) {
			performance += `, above the ${average}% average`;
		}
	}
	const sentences = [
		`${performance}.`,
		`Based on ${formatCompactCount(stats.battles, 'battle')} by ${formatCompactCount(stats.players, 'player')} in the last ${formatCount(stats.windowDays, 'day')}.`,
		fullArmy(army),
	];
	return armyPageMeta(sentences.join(' '));
}

/** A community army's page meta */
export function communityArmyPageMeta(army: PageMetaArmy & { username: string }): ArmyPageMeta {
	return armyPageMeta(`${strategy(army)}, shared by ${army.username}. ${fullArmy(army)}`);
}

/** @param text its link preview description, starting with its {@link strategy} */
function armyPageMeta(text: string): ArmyPageMeta {
	return { description: `Clash of Clans ${text}`, ogDescription: text };
}

/** @example "TH16 attack strategy" */
function strategy(army: PageMetaArmy) {
	return `TH${army.townHall} attack strategy`;
}

function fullArmy(army: PageMetaArmy) {
	// A written guide or videos of it, either's a guide
	const guide = army.hasGuide || army.videoGuides > 0 ? ', guide included,' : '';
	return `Get the full army${guide} and copy it straight into the game.`;
}

/**
 * A town hall's live meta listing page meta.
 *
 * @param total its listed armies (*should not* be of a filtered or later page)
 * @returns null without any listed armies
 */
export function townHallListingPageMeta(townHall: number, leader: ListingLeader | null, total: number): LinkPreviewMeta | null {
	if (!leader || total <= 0) {
		return null;
	}
	return {
		ogTitle: `TH${townHall} meta: the best armies winning right now`,
		ogDescription: `${leader.name} performs best, with ${leaderRate(leader)}. Every army is ranked from real top-player battles, updated every hour.`,
	};
}

/**
 * A unit's live meta listing page meta.
 *
 * @param total its listed armies (*should not* be of a filtered or later page)
 * @returns null without any listed armies
 */
export function unitListingPageMeta(unit: string, leader: ListingLeader | null, total: number): LinkPreviewMeta | null {
	if (!leader || total <= 0) {
		return null;
	}
	return {
		ogTitle: `${unit} meta: the best armies winning right now`,
		ogDescription: `${leader.name} performs best at TH${leader.townHall}, with ${leaderRate(leader)}. Every army is ranked from real top-player battles, updated every hour.`,
	};
}

/**
 * The site's own page meta (i.e. the home page).
 *
 * @returns null if no battles this week
 */
export function sitePageMeta(battlesThisWeek: number, trackedPlayers: number): LinkPreviewMeta | null {
	if (battlesThisWeek <= 0) {
		return null;
	}
	return {
		ogTitle: 'Clash of Clans armies that actually win right now',
		ogDescription: `Ranked every hour. ${formatCompactCount(battlesThisWeek, 'battle')} from ${formatCompactCount(trackedPlayers, 'top player')} just this week. See what's winning at every town hall, and copy it straight into the game.`,
	};
}

/** @example "a 71% 3-star rate in Legend League" */
function leaderRate(leader: ListingLeader) {
	return `a ${percent(leader.listingStats.threeStarRate)}% 3-star rate${leader.listingStats.legendLeague ? ' in Legend League' : ''}`;
}

/** A 0-1 share as a whole percentage */
function percent(share: number) {
	return Math.round(share * 100);
}

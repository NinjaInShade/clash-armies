import { LEGEND_I_TIER } from '#server/clash/battles.ts';
import { ARMIES_PAGE_SIZE } from '#shared/utils.ts';

/**
 * Settings for turning collected battles into live meta listings (why each exists is in `docs/live-meta.md`).
 */
export type LiveMetaConfig = {
	/** Days of battles considered */
	windowDays: number;
	/** Lowest league tier of the attacker, by town hall, for a battle to count. Town halls without one count every battle, unknown tiers included */
	proTierFloors: Record<number, number>;
	/** Battles deploying nearly every troop (see `hasNearFullTroops`) an archetype needs to be eligible, so it isn't made of quick wins or failed attacks */
	minNearFullTroopBattles: number;
	/** Distinct players an archetype needs to be eligible, i.e. its sample size (see {@link scoreArchetypes}) */
	minPlayers: number;
	/** Battles counted per player and archetype (their most recent), so a few players using an army a lot don't decide its rate */
	maxBattlesPerPlayer: number;
	/** Armies shown per town hall. A page of an army list by default, so a town hall's meta page has no pagination, while lists across town halls do */
	maxListSize: number;
	/** Days a listed army can go without ranking within {@link keepRank} before it's retired (its `armies` row is kept, for if it returns) */
	retireDays: number;
	/** Share of a choice's battles an option needs to be recommended (0 to 1), so a rarely used one can't win on luck */
	minChoiceShare: number;
	/** Battles a choice needs to be shown, and an option to be recommended */
	minStatBattles: number;
	/** Distinct players an option needs to be recommended, as {@link minStatBattles} battles can come from two players */
	minStatPlayers: number;
};

export const DEFAULT_API_ARMY_CONFIG: LiveMetaConfig = {
	windowDays: 30,
	proTierFloors: { 19: LEGEND_I_TIER, 18: 33, 17: 31 },
	minNearFullTroopBattles: 20,
	minPlayers: 30,
	maxBattlesPerPlayer: 10,
	maxListSize: ARMIES_PAGE_SIZE,
	retireDays: 7,
	minChoiceShare: 0.1,
	minStatBattles: 20,
	minStatPlayers: 10,
};

/** See {@link keepRank} */
const KEEP_RANK_MARGIN_PERCENT = 20;

/**
 * Battle totals of an archetype, over the battles that count, i.e. the window's pro battles,
 * at most {@link LiveMetaConfig.maxBattlesPerPlayer} per player (see `LiveMetaAPI.getArchetypeAggregates`).
 */
export type ArchetypeAggregateRow = {
	archetypeId: number;
	townHall: number;
	battles: number;
	threeStars: number;
	/** Battles against its own town hall */
	sameThBattles: number;
	sameThThreeStars: number;
	/** Sum of destruction percentages (0-100 each) */
	destructionSum: number;
	/** Sum of attack durations in seconds */
	durationSum: number;
	players: number;
	/** Sum of each player's 3-star rate (0-1), so divided by `players` it's the average player's 3-star rate */
	playerThreeStarRateSum: number;
	/** See `hasNearFullTroops` */
	nearFullTroopBattles: number;
};

/**
 * An archetype's score and rank within its town hall (see {@link scoreArchetypes}), stored in `api_archetype_scores` by the listing job.
 */
export type ArchetypeScore = {
	archetypeId: number;
	townHall: number;
	/** 1 is the best of its town hall, null when ineligible */
	rank: number | null;
	/** From 0 to 1, for ineligible archetypes too (which aren't ranked by it) */
	score: number;
	battles: number;
	threeStars: number;
	/** Battles against its own town hall */
	sameThBattles: number;
	sameThThreeStars: number;
	players: number;
	/** Not stored */
	nearFullTroopBattles: number;
	/** 0-100 */
	avgDestruction: number;
	avgDurationSec: number;
};

/**
 * Lower bound of the Wilson score interval for a success rate (95% by default).
 *
 * Unlike the plain rate, it's pulled down when there are few attempts, so e.g. 10/10 scores lower than 96/120.
 */
export function wilsonLowerBound(successes: number, total: number, z = 1.96) {
	if (total <= 0) {
		return 0;
	}
	const p = successes / total;
	const z2 = z * z;
	const centre = p + z2 / (2 * total);
	const margin = z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total));
	return (centre - margin) / (1 + z2 / total);
}

/**
 * Scores and ranks archetypes from their battle totals (see `LiveMetaAPI.getArchetypeAggregates`).
 *
 * - eligible with at least `minPlayers` players and `minNearFullTroopBattles` battles deploying nearly every troop
 * - its score is the {@link wilsonLowerBound} of the average player's 3-star rate, i.e. the rate we're 95% confident it at least
 *   achieves. Over players rather than battles, as a player's battles reflect that player's skill, so aren't independent
 * - ties are broken by average destruction, then by battles
 *
 * NOTE: never by any choice (e.g. spells), as share codes only list what was deployed,
 * so a quick win leaves them out, making fewer choices (e.g. spells) look better.
 *
 * @returns per town hall, the eligible archetypes by rank, then the ineligible ones (most battles first)
 */
export function scoreArchetypes(rows: ArchetypeAggregateRow[], config: LiveMetaConfig): Map<number, ArchetypeScore[]> {
	const byTownHall = new Map<number, ArchetypeScore[]>();
	for (const row of rows) {
		const list = byTownHall.get(row.townHall) ?? [];
		list.push({
			archetypeId: row.archetypeId,
			townHall: row.townHall,
			rank: null,
			score: wilsonLowerBound(row.playerThreeStarRateSum, row.players),
			battles: row.battles,
			threeStars: row.threeStars,
			sameThBattles: row.sameThBattles,
			sameThThreeStars: row.sameThThreeStars,
			players: row.players,
			nearFullTroopBattles: row.nearFullTroopBattles,
			avgDestruction: row.destructionSum / row.battles,
			avgDurationSec: row.durationSum / row.battles,
		});
		byTownHall.set(row.townHall, list);
	}

	const isEligible = (archetype: ArchetypeScore) => {
		return archetype.nearFullTroopBattles >= config.minNearFullTroopBattles && archetype.players >= config.minPlayers;
	};

	const compareArchetypes = (a: ArchetypeScore, b: ArchetypeScore) => {
		// Best first
		return b.score - a.score || b.avgDestruction - a.avgDestruction || b.battles - a.battles || a.archetypeId - b.archetypeId;
	};

	for (const [townHall, list] of byTownHall) {
		const eligible = list.filter(isEligible).toSorted(compareArchetypes);
		for (const [idx, archetype] of eligible.entries()) {
			// Having rank 0 is just strange
			archetype.rank = idx + 1;
		}
		const ineligible = list.filter((archetype) => !isEligible(archetype)).toSorted((a, b) => b.battles - a.battles || a.archetypeId - b.archetypeId);
		byTownHall.set(townHall, [...eligible, ...ineligible]);
	}

	return byTownHall;
}

/**
 * Listed armies ranked within this stay listed, a margin past `maxListSize` so that armies
 * around the last listed rank aren't retired and listed again every few days.
 */
export function keepRank(maxListSize: number) {
	return maxListSize + Math.ceil((maxListSize * KEEP_RANK_MARGIN_PERCENT) / 100);
}

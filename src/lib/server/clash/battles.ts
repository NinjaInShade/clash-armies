import type { Insertable } from 'kysely';
import type { BattleLogEntry, BattleType } from '#server/clash/ClashAPI.ts';
import type { ApiBattles } from '#server/db-types.d.ts';
import type { Database } from '#server/db.ts';
import { logger } from '#server/logger.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { analyseShareCode, type UnknownId } from '#shared/shareCode.ts';
import { MINUTE, WEEK } from '#shared/utils.ts';

/** Primary key of `api_battles` */
type BattleKey = { attackerTag: string; battleAt: Date };

/**
 * A battle ready to be stored, with its signature in place of its archetype (which may not exist yet).
 */
export type CollectedBattle = Omit<Insertable<ApiBattles>, 'archetypeId'> & {
	/** Null when the army couldn't be fully understood (e.g. unknown IDs after a game update) */
	signature: string | null;
};

/**
 * A tracked player, as needed to read their battle log.
 */
export type BattleLogOwner = {
	tag: string;
	/** Their current town hall, stamped onto their battles */
	townHall: number;
	/**
	 * When their town hall last changed, null if unknown.
	 *
	 * Battles before it are skipped, as they may have been at their previous town hall, which can skew results (i.e. hitting-down).
	 */
	townHallChangedAt: Date | null;
	/** Their current league tier, stamped onto their battles within {@link leagueWeekStart}'s week */
	leagueTier: number | null;
	/** When the league week their tier applies to started, null if unknown */
	leagueWeekStart: Date | null;
	/**
	 * Their tier in an earlier league week (e.g. the one that just ended), for that week's battles.
	 *
	 * Their tier is refreshed once a week is over, but battles from the end of it are often
	 * polled after (e.g. by players polled daily), so they'd otherwise get an unknown tier.
	 */
	previousLeague?: { tier: number | null; weekStart: Date | null };
	/** Their current trophies, stamped onto their attacks, null if unknown */
	trophies: number | null;
};

/**
 * League tier of Legend I, the only tier whose battles the API reports as battle type of `legend`.
 *
 * TODO: not sure I like defining this - this comes back to my question about keeping `battleType` in `v0_14_0.ts`.
 */
export const LEGEND_I_TIER = 36;

/**
 * How battle types are stored in `api_battles.battleType`.
 *
 * Only ranked and legend battles are collected, so only they have an ID.
 */
const BATTLE_TYPE_IDS: Partial<Record<BattleType, number>> = {
	ranked: 1,
	legend: 2,
};

/** Longest tag `api_battles` can store */
const MAX_TAG_LENGTH = 12;

/** Longest share code `api_battles` can store */
const MAX_SHARE_CODE_LENGTH = 512;

/**
 * How far apart two sightings of the same battle (by the same attacker, on the same defender) can be.
 *
 * The attacker's log times a battle around when it ended, and the defender's around when it started, so the
 * two differ by about the attack's duration (up to 3 minutes) plus ~10-30 seconds.
 *
 * The same two players can't fight each other twice this close together, so a generous window is safe.
 */
const DUPLICATE_WINDOW = MINUTE * 10;

/** How many unresolved battles {@link reparseUnknownBattles} handles at once */
const REPARSE_CHUNK_SIZE = 1000;

const log = logger('clash-armies:battles');

/**
 * Converts a tracked player's battle log into battles to store.
 *
 * Only ranked and legend battles with an army are kept, both attacks (the player's army) and defenses (the opponent's army).
 *
 * Battles from before the player's town hall last changed are skipped (see {@link BattleLogOwner.townHallChangedAt}).
 *
 * The other player's details come from the battle log entry, as they aren't necessarily tracked.
 *
 * @returns the battles, and any IDs the game data doesn't know (those battles get a null signature, to be re-parsed later)
 */
export function toBattles(owner: BattleLogOwner, entries: BattleLogEntry[], gameData: StaticGameData) {
	const battles: CollectedBattle[] = [];
	const unknown: UnknownId[] = [];

	for (const entry of entries) {
		const { armyShareCode, opponentTag, opponentTownHall } = entry;

		const battleType = BATTLE_TYPE_IDS[entry.battleType];
		if (!battleType) {
			continue;
		}
		if (!armyShareCode) {
			// No army means nothing was deployed
			continue;
		}
		if (opponentTag === null || opponentTownHall === null) {
			// No opponent means match was played
			continue;
		}
		if (owner.townHallChangedAt && entry.battleAt < owner.townHallChangedAt) {
			continue;
		}
		if (armyShareCode.length > MAX_SHARE_CODE_LENGTH) {
			log.warn(`Battle share code longer than the maximum allowed (${MAX_SHARE_CODE_LENGTH}): ${armyShareCode}`);
			continue;
		}
		if (opponentTag.length > MAX_TAG_LENGTH) {
			log.warn(`Battle opponent tag longer than the maximum allowed (${MAX_TAG_LENGTH}): ${opponentTag}`);
			continue;
		}

		// Ranked battles are only ever against players in the same league group, so the attacker's tier is the owner's, attack or defense
		const leagueTier = entry.battleType === 'legend' ? LEGEND_I_TIER : rankedTier(owner, entry.battleAt);
		// The opponent's trophies aren't in the log
		const attacker = entry.attack
			? { tag: owner.tag, townHall: owner.townHall, leagueTier, trophies: owner.trophies }
			: { tag: opponentTag, townHall: opponentTownHall, leagueTier, trophies: null };
		const defender = entry.attack ? { tag: opponentTag, townHall: opponentTownHall } : { tag: owner.tag, townHall: owner.townHall };

		const analysis = analyseShareCode(armyShareCode, attacker.townHall, gameData);
		unknown.push(...analysis.unknown);

		battles.push({
			attackerTag: attacker.tag,
			battleAt: entry.battleAt,
			defenderTag: defender.tag,
			shareCode: armyShareCode,
			signature: analysis.signature,
			troopHousing: analysis.troopHousing,
			attackerTh: attacker.townHall,
			defenderTh: defender.townHall,
			leagueTier: attacker.leagueTier,
			attackerTrophies: attacker.trophies,
			battleType,
			stars: entry.stars,
			destruction: Math.round(entry.destructionPercentage),
			durationSec: entry.durationSeconds,
		});
	}

	return { battles, unknown };
}

/**
 * The tier of a ranked battle in the owner's log, or null if it isn't known.
 *
 * Tiers only change between league weeks, so the owner's tier only applies to battles in its week.
 *
 * Older battles (e.g. the end of last week's) are from a tier no longer known, unless it's their previous tier's week.
 */
function rankedTier(owner: BattleLogOwner, battleAt: Date) {
	const current = tierInWeek(owner.leagueTier, owner.leagueWeekStart, battleAt);
	if (current !== null || !owner.previousLeague) {
		return current;
	}
	return tierInWeek(owner.previousLeague.tier, owner.previousLeague.weekStart, battleAt);
}

/**
 * `tier` if a ranked battle at `battleAt` is in the league week starting at `weekStart`, otherwise null.
 */
function tierInWeek(tier: number | null, weekStart: Date | null, battleAt: Date) {
	// Legend I battles are all reported as legend, so a ranked battle was in a tier before it
	if (tier === null || tier === LEGEND_I_TIER || weekStart === null) {
		return null;
	}
	if (battleAt < weekStart || +battleAt >= +weekStart + WEEK) {
		return null;
	}

	return tier;
}

/**
 * Stores battles, creating any new archetypes (as candidates).
 *
 * Battles already stored are ignored, e.g. a battle between two tracked players, seen from both sides.
 *
 * NOTE: ensure this is run in a transaction.
 *
 * @returns how many battles were new
 */
export async function storeBattles(db: Database, collected: CollectedBattle[]): Promise<number> {
	const unique = await withoutDuplicates(db, collected);
	if (!unique.length) {
		return 0;
	}

	const battles = await withAttackerTrophies(db, unique);
	const archetypeIds = await getArchetypeIds(db, battles);
	const rows = battles.map(({ signature, ...battle }) => ({
		...battle,
		archetypeId: signature ? (archetypeIds.get(signature) ?? null) : null,
	}));

	const result = await db.insertInto('api_battles').ignore().values(rows).executeTakeFirst();
	return Number(result.numInsertedOrUpdatedRows ?? 0);
}

/**
 * Fills in the trophies of attackers who are tracked, but whose battles came from someone else's log (i.e. a tracked player's defense).
 *
 * Otherwise, a battle between two tracked players would only have them when seen from the attacker's side first.
 */
async function withAttackerTrophies(db: Database, battles: CollectedBattle[]) {
	const unknownAttackers = new Set(battles.filter((battle) => battle.attackerTrophies == null).map((battle) => battle.attackerTag));
	if (!unknownAttackers.size) {
		return battles;
	}

	const players = await db
		.selectFrom('api_players')
		.where('tag', 'in', Array.from(unknownAttackers))
		.where('trophies', 'is not', null)
		.select(['tag', 'trophies'])
		.execute();
	const trophiesByTag = new Map(players.map((player) => [player.tag, player.trophies]));

	return battles.map((battle) => {
		return battle.attackerTrophies == null ? { ...battle, attackerTrophies: trophiesByTag.get(battle.attackerTag) ?? null } : battle;
	});
}

/**
 * Drops battles already stored, or repeated in `battles`.
 *
 * A battle between two tracked players is in both their logs, but each side
 * reports a different time, so the `api_battles` PK alone can't recognise it.
 *
 * Instead, a battle is the same one when it has the same attacker and defender, within {@link DUPLICATE_WINDOW}.
 */
async function withoutDuplicates(db: Database, battles: CollectedBattle[]) {
	if (!battles.length) {
		return [];
	}

	const times = battles.map((battle) => +battle.battleAt);
	const uniqueAttackers = Array.from(new Set(battles.map((battle) => battle.attackerTag)));

	const stored = await db
		.selectFrom('api_battles')
		.where('attackerTag', 'in', uniqueAttackers)
		// Bounded, so only recent partitions are searched
		.where('battleAt', '>=', new Date(Math.min(...times) - DUPLICATE_WINDOW))
		.where('battleAt', '<=', new Date(Math.max(...times) + DUPLICATE_WINDOW))
		.select(['attackerTag', 'defenderTag', 'battleAt'])
		.execute();

	const pairKey = (battle: (typeof stored)[number]) => {
		return `${battle.attackerTag} ${battle.defenderTag}`;
	};

	// Attacker and defender -> times they've fought
	const seen = new Map<string, number[]>();
	for (const battle of stored) {
		const key = pairKey(battle);
		const pairTimes = seen.getOrInsert(key, []);
		pairTimes.push(+battle.battleAt);
	}

	return battles.filter((battle) => {
		const key = pairKey(battle);
		const pairTimes = seen.getOrInsert(key, []);
		const outsideWindowTime = pairTimes.some((time) => Math.abs(time - +battle.battleAt) <= DUPLICATE_WINDOW);
		if (outsideWindowTime) {
			return false;
		}
		pairTimes.push(+battle.battleAt);
		return true;
	});
}

/**
 * Attempt to identify battles with a null archetype (i.e. unknown IDs at the time), e.g. after game data is updated with a new troop.
 *
 * Their troop housing is filled in too, as it's null along with the archetype (see {@link analyseShareCode}).
 *
 * Battles that still can't be understood stay as they are.
 *
 * @returns how many battles were checked, and how many now have an archetype
 */
export async function reparseUnknownBattles(db: Database, gameData: StaticGameData) {
	let checked = 0;
	let resolved = 0;

	// Battles still unresolved stay null, so page through by primary key rather than re-reading them
	let cursor: BattleKey | null = null;

	while (true) {
		let query = db
			.selectFrom('api_battles')
			.where('archetypeId', 'is', null)
			.select(['attackerTag', 'battleAt', 'shareCode', 'attackerTh'])
			.orderBy('attackerTag')
			.orderBy('battleAt')
			.limit(REPARSE_CHUNK_SIZE);
		if (cursor !== null) {
			query = query.where((eb) => eb(eb.refTuple('attackerTag', 'battleAt'), '>', eb.tuple(cursor!.attackerTag, cursor!.battleAt)));
		}

		const rows = await query.execute();
		if (!rows.length) {
			break;
		}

		checked += rows.length;
		cursor = rows.at(-1) ?? null;

		const battles = rows.flatMap((row) => {
			const { signature, troopHousing } = analyseShareCode(row.shareCode, row.attackerTh, gameData);
			return signature ? [{ ...row, signature, troopHousing }] : [];
		});
		if (!battles.length) {
			continue;
		}

		await db.transaction().execute(async (tx) => {
			const archetypeIds = await getArchetypeIds(tx, battles);
			for (const battle of battles) {
				await tx
					.updateTable('api_battles')
					.where('attackerTag', '=', battle.attackerTag)
					.where('battleAt', '=', battle.battleAt)
					.set({ archetypeId: archetypeIds.get(battle.signature), troopHousing: battle.troopHousing })
					.execute();
			}
		});
		resolved += battles.length;
	}

	return { checked, resolved };
}

/**
 * Map battle signatures to archetype IDs.
 *
 * Creates archetypes (as candidates) for any signatures that are new.
 *
 * @returns map of signature to archetype ID
 */
async function getArchetypeIds(db: Database, battles: Pick<CollectedBattle, 'signature' | 'attackerTh'>[]) {
	// A signature includes the town hall, so each signature only ever has one
	const signatureToTh = new Map<string, number>();
	for (const battle of battles) {
		if (battle.signature) {
			signatureToTh.set(battle.signature, battle.attackerTh);
		}
	}
	if (!signatureToTh.size) {
		return new Map<string, number>();
	}

	async function selectArchetypes(signatures: string[]) {
		const rows = await db.selectFrom('api_archetypes').where('signature', 'in', signatures).select(['id', 'signature']).execute();
		return rows.map((row) => [row.signature, row.id] as const);
	}

	const initial = await selectArchetypes(Array.from(signatureToTh.keys()));
	const ids = new Map(initial);

	// Only insert new signatures
	const missing = Array.from(signatureToTh).filter(([signature]) => !ids.has(signature));
	if (missing.length) {
		await db
			.insertInto('api_archetypes')
			.ignore()
			.values(missing.map(([signature, townHall]) => ({ signature, townHall })))
			.execute();

		const missingSignatures = missing.map(([signature]) => signature);
		for (const [signature, id] of await selectArchetypes(missingSignatures)) {
			ids.set(signature, id);
		}
	}

	return ids;
}

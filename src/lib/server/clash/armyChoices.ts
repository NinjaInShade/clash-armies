/*
 * Choices: the parts of an army players pick per battle, within an archetype (its core troops)
 */

import { sql } from 'kysely';
import { wilsonLowerBound, type LiveMetaConfig } from '#server/clash/archetypeScoring.ts';
import type { StaticGameData, TownHall } from '#shared/gameData.ts';
import { majorUnits, supportTroops, troopHousing, type ResolvedShareCode, type ResolvedUnit } from '#shared/shareCode.ts';

/** A battle of an archetype, with its army read */
export type ChoiceBattle = {
	army: ResolvedShareCode;
	stars: number;
	attackerTag: string;
};

export type ChoiceOption = {
	/** Also its label, e.g. "Spiky Ball + Snake Bracelet" */
	key: string;
	/** What it's made of (unit, equipment or pet names), e.g. ["Spiky Ball", "Snake Bracelet"], empty for "None" */
	names: string[];
	battles: number;
	threeStars: number;
	/** Distinct attackers */
	players: number;
};

/**
 * A {@link ChoiceOption}, with what's needed to pick it (see {@link pickOption}).
 */
export type PickableOption = ChoiceOption & {
	/** Sum of each player's 3-star rate (0-1) with it - divided by `players`, the average player's 3-star rate */
	playerThreeStarRateSum: number;
};

export type ArmyChoice = {
	/** e.g. "troops", "heroes", "spells", "equipment:Barbarian King", "pet:Barbarian King", "siege", "clanCastle" or "clanCastleSpells" */
	key: string;
	/** Battles the choice applies to (i.e. only those that are relevant, e.g. those using the hero, or casting every spell) */
	battles: number;
	/** Most used first */
	options: ChoiceOption[];
	/**
	 * The recommended option - the key of the recommended {@link ChoiceOption}.
	 *
	 * Null for clan castle units (which aren't picked) or without battles. TODO: think this is out of date.
	 */
	pick: string | null;
	/** Whether a battle can have several options at once (clan castle units), so options don't add up to `battles` */
	multiple: boolean;
};

const NONE = 'None';

/** Choices a battle can have several options of at once (i.e. each unit is its own option), so none is picked */
const MULTIPLE_CHOICES = new Set(['clanCastle', 'clanCastleSpells']);

/**
 * The choices that make an army what it is, which the recommended army matches before any others
 */
const MAIN_CHOICES = new Set(['troops', 'heroes', 'spells', 'siege']);

/**
 * Percentage of its town hall's troop capacity a battle needs to deploy to have deployed nearly every troop (see {@link hasNearFullTroops}).
 */
const NEAR_FULL_TROOP_PERCENT = 90;

/**
 * Complete battles needed for the recommended army to be picked from them, rather than
 * from those deploying nearly every troop (see {@link recommendBattles}).
 */
const MIN_COMPLETE_BATTLES = 20;

/**
 * Army camp spells taking at least this percentage of spell housing are part of a {@link spellSet}.
 */
const SPELL_SET_PERCENT = 25;

/**
 * Every choice of an archetype's battles, with what's recommended for each.
 *
 * Choices are in a deterministic order: support troops, spells, siege, clan castle troops and spells, heroes, then per hero (game order) equipment and pet.
 */
export function analyseChoices(battles: ChoiceBattle[], townHall: number, gameData: StaticGameData, config: LiveMetaConfig): ArmyChoice[] {
	const thData = gameData.index.townHalls.byLevel(townHall);
	type OptionCounts = ChoiceOption & { byPlayer: Map<string, { battles: number; threeStars: number }> };
	const counts = new Map<string, { battles: number; multiple: boolean; options: Map<string, OptionCounts> }>();

	for (const battle of battles) {
		const options = battleOptions(battle.army, thData, gameData);
		const threeStar = battle.stars === 3;

		for (const [choiceKey, battleChoiceOptions] of options) {
			const choice = counts.getOrInsert(choiceKey, { battles: 0, multiple: MULTIPLE_CHOICES.has(choiceKey), options: new Map() });
			choice.battles++;

			for (const { key: optionKey, names } of battleChoiceOptions) {
				const option = choice.options.getOrInsert(optionKey, { key: optionKey, names, battles: 0, threeStars: 0, players: 0, byPlayer: new Map() });
				option.battles++;
				option.threeStars += threeStar ? 1 : 0;
				const player = option.byPlayer.getOrInsert(battle.attackerTag, { battles: 0, threeStars: 0 });
				player.battles++;
				player.threeStars += threeStar ? 1 : 0;
				option.players = option.byPlayer.size;
			}
		}
	}

	const heroKeys = gameData.index.heroes.names.flatMap((hero) => [`equipment:${hero}`, `pet:${hero}`]);
	const order = ['troops', 'spells', 'siege', 'clanCastle', 'clanCastleSpells', 'heroes', ...heroKeys];

	return Array.from(counts)
		.toSorted(([a], [b]) => order.indexOf(a) - order.indexOf(b))
		.map(([key, choice]) => {
			const pickable = Array.from(choice.options.values())
				.map(({ byPlayer, ...option }): PickableOption => {
					const playerThreeStarRateSum = byPlayer.values().reduce((sum, player) => sum + player.threeStars / player.battles, 0);
					return { ...option, playerThreeStarRateSum };
				})
				.toSorted((a, b) => b.battles - a.battles || a.key.localeCompare(b.key));
			const pick = choice.multiple ? null : pickOption(pickable, choice.battles, config);
			const options = pickable.map(({ playerThreeStarRateSum: _sum, ...option }) => option);
			return { key, battles: choice.battles, options, pick, multiple: choice.multiple };
		});
}

/**
 * The recommended option of a choice - the most used, unless another is clearly better:
 *   - used in at least `minChoiceShare` of its battles, `minStatBattles` battles and by `minStatPlayers` players,
 *   - with the best {@link wilsonLowerBound} of the average player's 3-star rate, over its players (so a rare option can't win on luck),
 *   - which is above the most used option's average player's 3-star rate.
 *
 * The most used is the default, as most differences between options are small and noisy (and only associations,
 * as better players may favour an option), while what most players use is a safe recommendation.
 *
 * Over players rather than battles, as with ranking (see `scoreArchetypes`), as a player's battles aren't independent.
 *
 * @param options options sorted by most used first
 */
export function pickOption(options: PickableOption[], battles: number, config: Pick<LiveMetaConfig, 'minChoiceShare' | 'minStatBattles' | 'minStatPlayers'>) {
	const mostUsed = options.at(0);
	if (!mostUsed) {
		return null;
	}

	const common = options.filter((option) => {
		return option.battles >= battles * config.minChoiceShare && option.battles >= config.minStatBattles && option.players >= config.minStatPlayers;
	});
	const best = common
		.map((option) => ({ option, score: wilsonLowerBound(option.playerThreeStarRateSum, option.players) }))
		.toSorted((a, b) => b.score - a.score || b.option.battles - a.option.battles)
		.at(0);

	if (best && best.score > mostUsed.playerThreeStarRateSum / mostUsed.players) {
		return best.option.key;
	}
	return mostUsed.key;
}

/**
 * Battles best matching the recommended options first:
 *   - the most main picks matched (see {@link MAIN_CHOICES})
 *   - then the most picks matched overall
 *   - then closest to the average army (see {@link byClosestToAverage})
 *   - then the newest.
 *
 * Only complete battles (see {@link isComplete}) are considered, as only those show everything brought, unless there
 * are fewer than {@link MIN_COMPLETE_BATTLES} of them. Then it's those deploying nearly every troop (see {@link hasNearFullTroops}),
 * which ranked archetypes have enough of, rather than every battle, as a quick win leaving most of the army undeployed
 * would otherwise be recommended.
 *
 * @param battles battles sorted by newest first
 */
export function recommendBattles<T extends ChoiceBattle>(battles: T[], choices: ArmyChoice[], townHall: number, gameData: StaticGameData): T[] {
	const thData = gameData.index.townHalls.byLevel(townHall);
	const complete = battles.filter((battle) => thData && isComplete(battle.army, thData));
	const candidates = complete.length >= MIN_COMPLETE_BATTLES ? complete : battles.filter((battle) => thData && hasNearFullTroops(battle.army, thData));

	const picks = new Map(
		choices.flatMap((choice) => {
			if (choice.pick === null) {
				return [];
			}
			return [[choice.key, choice.pick] as const];
		})
	);

	const matches = (battle: T) => {
		let main = 0;
		let total = 0;
		const options = battleOptions(battle.army, thData, gameData);
		for (const [choiceKey, battleChoiceOptions] of options) {
			const pick = picks.get(choiceKey)!;
			if (picks.has(choiceKey) && battleChoiceOptions.some((option) => option.key === pick)) {
				total++;
				main += MAIN_CHOICES.has(choiceKey) ? 1 : 0;
			}
		}
		return { main, total };
	};

	// Sorting is stable, so after matches, ties stay in closeness order, and newest first after that
	return byClosestToAverage(candidates)
		.map((battle) => ({ battle, matches: matches(battle) }))
		.toSorted((a, b) => b.matches.main - a.matches.main || b.matches.total - a.matches.total)
		.map(({ battle }) => battle);
}

/**
 * Whether a battle deployed a full army.
 *
 * That means heroes, army camp troops, spells, and clan castle troops and spells (i.e. it shows everything brought).
 */
export function isComplete(army: ResolvedShareCode, thData: TownHall) {
	return (
		hasFullHeroes(army, thData) &&
		hasFullTroops(army, thData) &&
		hasFullSpells(army, thData) &&
		housing(army.ccUnits, 'Troop') >= thData.ccTroopCapacity &&
		hasFullCastleSpells(army, thData)
	);
}

/**
 * Whether a battle deployed as many heroes as its town hall allows (so its heroes deployed match the heroes brought).
 *
 * That's the fewest of its heroes unlocked and its hero slots (see `heroSlots`).
 *
 * NOTE: a hero being upgraded can't be brought, so at lower town halls with only a few heroes, this leaves those battles out.
 */
export function hasFullHeroes(army: Pick<ResolvedShareCode, 'heroes'>, thData: TownHall) {
	const unlocked = Object.values(thData.heroMaxLevels).filter((level) => level !== undefined && level > 0).length;
	return new Set(army.heroes.map((hero) => hero.info.name)).size >= Math.min(thData.heroSlots, unlocked);
}

/**
 * Whether a battle deployed every army camp troop it could carry (so its troops deployed match the troops brought).
 *
 * NOTE: a player's capacity can be below the town hall's (e.g. army camps not yet upgraded), which this leaves out.
 */
export function hasFullTroops(army: ResolvedShareCode, thData: TownHall) {
	return troopHousing(army.units) >= thData.troopCapacity;
}

/**
 * Whether a battle deployed at least {@link NEAR_FULL_TROOP_PERCENT}% of the troops it could carry.
 *
 * Unlike {@link hasFullTroops}, this allows for a few troops left undeployed, or army camps not yet upgraded, but not for a
 * core troop left undeployed (which moves the battle to another archetype, see `signature`).
 */
export function hasNearFullTroops(army: ResolvedShareCode, thData: TownHall) {
	return isNearFullTroops(troopHousing(army.units), thData);
}

/** Whether a battle's troop housing is nearly every troop its town hall can carry */
export function isNearFullTroops(troopHousing: number, thData: Pick<TownHall, 'troopCapacity'>) {
	return troopHousing * 100 >= thData.troopCapacity * NEAR_FULL_TROOP_PERCENT;
}

/** {@link isNearFullTroops} as a SQL condition on an `api_battles` row */
export function isNearFullTroopsSQL(gameData: StaticGameData) {
	const capacities = gameData.townHalls.map((townHall) => {
		return sql`WHEN ${townHall.level} THEN ${townHall.troopCapacity}`;
	});
	return sql<number>`troopHousing * 100 >= (CASE attackerTh ${sql.join(capacities, sql` `)} END) * ${NEAR_FULL_TROOP_PERCENT}`;
}

/** Whether a battle cast every spell it could carry */
export function hasFullSpells(army: ResolvedShareCode, thData: TownHall) {
	return housing(army.units, 'Spell') >= thData.spellCapacity;
}

/** Whether a battle cast every clan castle spell it could carry */
export function hasFullCastleSpells(army: ResolvedShareCode, thData: TownHall) {
	return housing(army.ccUnits, 'Spell') >= thData.ccSpellCapacity;
}

/**
 * The main spells of an army - army camp spells taking at least {@link SPELL_SET_PERCENT}%
 * of spell housing, so one-off spells don't count as a whole different set.
 *
 * Spells are compared as a set because they're used together, so how well a spell works depends on other spells.
 *
 * NOTE: battle share codes only list what was deployed, so for battles this is the spells *cast*, not brought.
 * A quick win leaves spells out, so spell sets are skewed by outcome - only judge them on battles that cast every spell.
 *
 * @returns clash IDs of the main spells of an army, sorted by most space taken
 * @example [2, 35]
 */
export function spellSet(army: Pick<ResolvedShareCode, 'units'>): number[] {
	return majorUnits(army.units, 'Spell', SPELL_SET_PERCENT);
}

/**
 * Battles sorted by how close their army is to the average army (by summed housing difference per unit).
 *
 * NOTE: the sort is stable, so give battles newest first for ties to go to the newest.
 */
export function byClosestToAverage<T extends { army: ResolvedShareCode }>(battles: T[]): T[] {
	const housingByBattle = battles.map((battle) => housingByUnit(battle.army));
	const average = new Map<string, number>();

	for (const units of housingByBattle) {
		for (const [key, amount] of units) {
			const currAverage = average.get(key) ?? 0;
			average.set(key, currAverage + amount / battles.length);
		}
	}

	// Every unit is in the average, so a battle missing one counts its whole average as the difference
	const distance = (units: Map<string, number>) => {
		let sum = 0;
		for (const [key, amount] of average) {
			const housing = units.get(key) ?? 0;
			sum += Math.abs(housing - amount);
		}
		return sum;
	};

	return battles
		.map((battle, i) => ({ battle, distance: distance(housingByBattle[i]) }))
		.toSorted((a, b) => a.distance - b.distance)
		.map(({ battle }) => battle);
}

/**
 * The option of each choice an army takes, keyed by choice key (several for clan castle units), e.g. to tell which option the army shown uses.
 *
 * Unlike a battle's (see {@link battleOptions}), every choice the army has counts, deployed in full or not, as a saved army is everything brought.
 */
export function armyOptions(army: ResolvedShareCode, townHall: number, gameData: StaticGameData): Record<string, string[]> {
	const options = battleOptions(army, gameData.index.townHalls.byLevel(townHall), gameData, false);
	return Object.fromEntries(Array.from(options, ([choiceKey, choiceOptions]) => [choiceKey, choiceOptions.map((option) => option.key)]));
}

/**
 * The option a battle took for each choice that applies to it (several for clan castle units).
 *
 * @param requireFull whether choices a quick win can leave out (e.g. spells) only apply when deployed in full, as only then is the battle's option known
 */
function battleOptions(army: ResolvedShareCode, thData: TownHall | undefined, gameData: StaticGameData, requireFull = true) {
	const options = new Map<string, Pick<ChoiceOption, 'key' | 'names'>[]>();

	/** An option of the given names, labelled by joining them, e.g. "Spiky Ball + Snake Bracelet" */
	const set = (names: string[]) => {
		return { key: names.length ? names.join(' + ') : NONE, names };
	};

	// A quick win can leave support troops out, making fewer look better (as with spells)
	if (thData && (!requireFull || hasFullTroops(army, thData))) {
		const troops = supportTroops(army, thData).flatMap((clashId) => gameData.index.troops.byClashId(clashId)?.name ?? []);
		options.set('troops', [set(troops)]);
	}

	if (thData && (!requireFull || hasFullHeroes(army, thData))) {
		const heroNames = new Set(army.heroes.map((hero) => hero.info.name));
		options.set('heroes', [set(gameData.index.heroes.names.filter((name) => heroNames.has(name)))]);
	}

	if (thData && (!requireFull || hasFullSpells(army, thData))) {
		const spells = spellSet(army).flatMap((clashId) => gameData.index.spells.byClashId(clashId)?.name ?? []);
		options.set('spells', [set(spells)]);
	}

	for (const hero of army.heroes) {
		const equipment = hero.equipment.map((eq) => eq.name).toSorted();
		options.set(`equipment:${hero.info.name}`, [set(equipment)]);
		// Not before pets are unlocked, or every battle would count as "None"
		if (thData && thData.maxPetHouse !== null) {
			options.set(`pet:${hero.info.name}`, [set(hero.pet ? [hero.pet.name] : [])]);
		}
	}

	// Where it's carried doesn't change how it's used, so the army camp and clan castle count as the same option
	const siege = army.units.find((u) => u.info.type === 'Siege') ?? army.ccUnits.find((u) => u.info.type === 'Siege');
	options.set('siege', [set(siege ? [siege.info.name] : [])]);

	const castleTroops = Array.from(new Set(army.ccUnits.filter((u) => u.info.type === 'Troop').map((u) => u.info.name)));
	options.set('clanCastle', castleTroops.length ? castleTroops.map((name) => set([name])) : [set([])]);

	// Not before clan castle spells are unlocked, or every battle would count as "None"
	if (thData && thData.ccSpellCapacity > 0 && (!requireFull || hasFullCastleSpells(army, thData))) {
		const castleSpells = Array.from(new Set(army.ccUnits.filter((u) => u.info.type === 'Spell').map((u) => u.info.name)));
		options.set(
			'clanCastleSpells',
			castleSpells.map((name) => set([name]))
		);
	}

	return options;
}

function housing(units: ResolvedUnit[], type: ResolvedUnit['info']['type']) {
	return units.filter((u) => u.info.type === type).reduce((sum, u) => sum + u.housingSpace * u.amount, 0);
}

/**
 * Housing space per unit (army camp and clan castle counted separately).
 *
 * Keyed by {HOME}:{TYPE}:{CLASH_ID}, e.g. `armyCamp:Troop:7` -> 70.
 */
function housingByUnit(army: ResolvedShareCode) {
	const byUnit = new Map<string, number>();

	const add = (home: string, units: ResolvedUnit[]) => {
		for (const { info, amount, housingSpace } of units) {
			const key = `${home}:${info.type}:${info.clashId}`;
			byUnit.set(key, (byUnit.get(key) ?? 0) + housingSpace * amount);
		}
	};

	add('armyCamp', army.units);
	add('clanCastle', army.ccUnits);

	return byUnit;
}

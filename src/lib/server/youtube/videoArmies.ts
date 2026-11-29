import { ArmyModel } from '#models/Army.svelte.ts';
import { isNearFullTroops } from '#server/clash/armyChoices.ts';
import type { StaticGameData, TownHall } from '#shared/gameData.ts';
import { coreTroops, parseShareCode, resolveShareCode, signature, troopHousing, type ResolvedShareCode, type ResolvedUnit } from '#shared/shareCode.ts';
import { validateArmy } from '#shared/validation.ts';

export const MAX_SHARE_CODE_LENGTH = 512;

/** Most army links kept per video (e.g. a "top 10 armies" video at most, anything more is unlikely to be a guide) */
export const MAX_ARMIES_PER_VIDEO = 10;

const ARMY_LINK_PATTERN = /https?:\/\/link\.clashofclans\.com\/[^\s"'<>]*/gi;

const SHARE_CODE_PATTERN = /^[a-z0-9_-]+/i;

/** Town halls named in a title, e.g. "TH17", "TH 17", "Town Hall 17", "Town Hall 19s" */
const TITLE_TOWN_HALL_PATTERN = /\b(?:th|town\s*hall)\s*-?\s*(\d{1,2})(?!\d)/gi;

/**
 * Relative weight of each part of an army in {@link armySimilarity}.
 *
 * Armies are only compared with the same signature, so their core troops always match. That leaves the support troops and spells,
 * which are what players vary most within the same army, then the hero equipment. Least of all are the parts that matter less to
 * how an army plays (e.g. pets or the siege machine).
 *
 * NOTE: in the order differences are listed (see {@link armyDifferences}).
 */
const SIMILARITY_WEIGHTS = {
	supportTroops: 0.35,
	spells: 0.3,
	siege: 0.05,
	equipment: 0.2,
	pets: 0.05,
	clanCastle: 0.05,
};
type ArmyPart = keyof typeof SIMILARITY_WEIGHTS;

/**
 * Parts compared even when only one army has any (e.g. a guide without spells isn't the same army as one with).
 *
 * The rest are only compared when both armies have some, as community armies often leave them out (e.g. no clan castle).
 */
const ALWAYS_COMPARED = new Set<ArmyPart>(['supportTroops', 'spells']);

/**
 * Support troops are compared out of at least this percentage of the troop capacity, so a few troops more or
 * fewer in an army with little other support (e.g. one Headhunter) don't count as the whole part being different.
 */
const MIN_SUPPORT_PERCENT = 10;

const EXTRA_LABELS: Partial<Record<ArmyPart, string>> = {
	siege: 'a siege machine',
	equipment: 'hero equipment',
	pets: 'pets',
	clanCastle: 'a clan castle',
};

/** The share codes of every army link in some text (e.g. a video's description), in order and without duplicates */
export function extractShareCodes(text: string): string[] {
	const codes = new Set<string>();
	for (const [link] of text.matchAll(ARMY_LINK_PATTERN)) {
		let url: URL;
		try {
			url = new URL(link);
		} catch {
			continue;
		}
		if (url.searchParams.get('action')?.toLowerCase() !== 'copyarmy') {
			continue;
		}
		const code = url.searchParams.get('army')?.match(SHARE_CODE_PATTERN)?.[0];
		if (!code || code.length > MAX_SHARE_CODE_LENGTH) {
			continue;
		}
		codes.add(code);
	}
	return Array.from(codes).slice(0, MAX_ARMIES_PER_VIDEO);
}

/**
 * Town halls a title names.
 *
 * @example "Best TH17 Attack Strategy" would return `[17]`
 */
export function titleTownHalls(title: string, gameData: StaticGameData): number[] {
	const levels = Array.from(title.matchAll(TITLE_TOWN_HALL_PATTERN), (m) => Number(m[1]));
	return Array.from(new Set(levels)).filter((level) => gameData.index.townHalls.byLevel(level));
}

/** A video army as it would be at one town hall */
export type VideoArmyAnalysis = { townHall: number; army: ResolvedShareCode; signature: string };

/**
 * The town halls a video army is likely for, with the army and its signature at each (lowest town hall first).
 *
 * Share codes don't include the town hall, so we have to make an educated guess.
 * Town halls the army is valid at are candidates, and those it nearly fills every troop of are likely, as guides normally link whole armies. In order:
 *   1) The one town hall in the title the army is likely at
 *   2) The one town hall in the title the army is valid at (e.g. a guide leaving room for something)
 *   3) The lowest town hall the army is likely at, and any above with the same troop capacity, as the army fills those
 *      just as well (e.g. TH18 and TH19), so it's as likely for any of them. Consecutive town halls' troop capacities are
 *      otherwise typically close to each other, so a full army is also "nearly full" a town hall or two above, where it would leave room
 *   4) The lowest town hall the army is valid at - e.g. an army made where its units unlock, without filling the camps
 *
 * NOTE: empty when the share code isn't fully understood (e.g. unknown IDs after a game update), or it isn't valid anywhere.
 */
export function analyseVideoArmy(shareCode: string, title: string, gameData: StaticGameData): VideoArmyAnalysis[] {
	const parsed = parseShareCode(shareCode);
	if (parsed.unrecognised.length || !resolveShareCode(parsed, gameData, null).army) {
		return [];
	}

	const valid = new Map<number, ResolvedShareCode>();
	const likely: number[] = [];
	for (const level of gameData.index.townHalls.levels) {
		const army = resolveVideoArmy(shareCode, level, gameData);
		if (!army) {
			continue;
		}
		valid.set(level, army);

		const housing = troopHousing(army.units);
		const thData = gameData.index.townHalls.byLevel(level)!;
		if (isNearFullTroops(housing, thData)) {
			likely.push(level);
		}
	}

	const onlyOne = (levels: number[]) => {
		if (levels.length === 1) {
			return levels[0];
		}
		return null;
	};
	const capacity = (level: number) => {
		return gameData.index.townHalls.byLevel(level)!.troopCapacity;
	};
	const townHallsNamed = titleTownHalls(title, gameData);
	const oneTownHallLikely = onlyOne(townHallsNamed.filter((level) => likely.includes(level)));
	const oneTownHallValid = onlyOne(townHallsNamed.filter((level) => valid.has(level)));

	let townHalls: number[] = [];
	const named = oneTownHallLikely ?? oneTownHallValid;
	if (named !== null) {
		townHalls = [named];
	} else if (likely.length) {
		townHalls = likely.filter((level) => capacity(level) === capacity(likely[0]));
	} else if (valid.size) {
		townHalls = [valid.keys().next().value!];
	}

	return townHalls.map((townHall) => {
		const army = valid.get(townHall)!;
		return { townHall, army, signature: signature(army, gameData.index.townHalls.byLevel(townHall)!) };
	});
}

/** A video army resolved at a town hall, or null if it isn't a valid army there */
export function resolveVideoArmy(shareCode: string, townHall: number, gameData: StaticGameData): ResolvedShareCode | null {
	const { army } = resolveShareCode(parseShareCode(shareCode), gameData, townHall);
	if (!army) {
		return null;
	}
	try {
		const model = ArmyModel.fromResolvedShareCode(army, gameData);
		model.townHall = townHall;

		const data = model.getSaveData();
		data.name = 'stub';

		validateArmy(data, gameData);

		return army;
	} catch {
		return null;
	}
}

/**
 * How similar two armies (of the same town hall and signature) are, from 0 (nothing alike) to 1 (the same).
 *
 * Each part (support troops, spells, equipment, etc...) is compared by how much of it the two share (see {@link overlap}),
 * weighted by {@link SIMILARITY_WEIGHTS}, so e.g. swapping a Healer for an Ice Golem costs more than swapping 2 of 11 spell slots.
 *
 * Parts neither army has are left out, as are optional ones only one has (see {@link ALWAYS_COMPARED}).
 */
export function armySimilarity(a: ResolvedShareCode, b: ResolvedShareCode, townHall: Pick<TownHall, 'troopCapacity'>): number {
	const partsA = armyParts(a, 'housing', townHall);
	const partsB = armyParts(b, 'housing', townHall);
	const minSupport = (townHall.troopCapacity * MIN_SUPPORT_PERCENT) / 100;

	let score = 0;
	let weights = 0;
	for (const [part, weight] of Object.entries(SIMILARITY_WEIGHTS) as [ArmyPart, number][]) {
		const partA = partsA[part];
		const partB = partsB[part];
		if (!isCompared(part, partA, partB)) {
			continue;
		}
		let unweightedScore: number;
		if (part === 'siege') {
			unweightedScore = sharesAny(partA, partB);
		} else {
			unweightedScore = overlap(partA, partB, part === 'supportTroops' ? minSupport : 0);
		}
		score += weight * unweightedScore;
		weights += weight;
	}

	return weights ? score / weights : 1;
}

/**
 * What a video army has more and fewer of than an army, by name (e.g. "2 Healer", "Giant Arrow", "Unicorn (Archer Queen)", "CC: 1 Rage Spell"),
 * most important parts first (see {@link SIMILARITY_WEIGHTS}), and the parts the video's army has that the army leaves out (`extras`, e.g. "a clan castle").
 *
 * Only the parts {@link armySimilarity} compares, so the differences effectively explain the score.
 * Every troop is listed though, as core troops differing in amount is part of what makes the support troops differ.
 */
export function armyDifferences(
	video: ResolvedShareCode,
	army: ResolvedShareCode,
	townHall: Pick<TownHall, 'troopCapacity'>
): { more: string[]; fewer: string[]; extras: string[] } {
	const partsVideo = armyParts(video, 'amount', townHall);
	const partsArmy = armyParts(army, 'amount', townHall);
	const troopsVideo = armyParts(video, 'amount', null).supportTroops;
	const troopsArmy = armyParts(army, 'amount', null).supportTroops;

	const more: string[] = [];
	const fewer: string[] = [];
	const extras: string[] = [];

	for (const part of Object.keys(SIMILARITY_WEIGHTS) as ArmyPart[]) {
		const partVideo = part === 'supportTroops' ? troopsVideo : partsVideo[part];
		const partArmy = part === 'supportTroops' ? troopsArmy : partsArmy[part];
		if (!isCompared(part, partVideo, partArmy)) {
			const extra = EXTRA_LABELS[part];
			if (extra && partVideo.size) {
				extras.push(extra);
			}
			continue;
		}
		if (part === 'siege' && sharesAny(partVideo, partArmy)) {
			continue;
		}
		const counted = part === 'supportTroops' || part === 'spells' || part === 'clanCastle';
		const prefix = part === 'clanCastle' ? 'CC: ' : '';
		for (const key of new Set([...partVideo.keys(), ...partArmy.keys()])) {
			const diff = (partVideo.get(key) ?? 0) - (partArmy.get(key) ?? 0);
			if (!diff) {
				continue;
			}
			const label = `${prefix}${counted ? `${Math.abs(diff)} ` : ''}${key}`;
			if (diff > 0) {
				more.push(label);
			} else {
				fewer.push(label);
			}
		}
	}

	return { more, fewer, extras };
}

/** Whether {@link armySimilarity} compares a part of two armies */
function isCompared(part: ArmyPart, a: Map<string, number>, b: Map<string, number>) {
	return ALWAYS_COMPARED.has(part) ? a.size > 0 || b.size > 0 : a.size > 0 && b.size > 0;
}

/**
 * Each part of an army, as amounts by name.
 *
 * Housing space for units (or their count, with `units` as 'amount'), or 1 for equipment, pets and sieges.
 *
 * @param townHall leaves out the army's core troops from its support troops (see {@link coreTroops}), or null to keep every troop
 */
function armyParts(
	army: ResolvedShareCode,
	units: 'housing' | 'amount',
	townHall: Pick<TownHall, 'troopCapacity'> | null
): Record<ArmyPart, Map<string, number>> {
	const value = (unit: ResolvedUnit) => {
		if (units === 'housing') {
			return unit.housingSpace * unit.amount;
		}
		return unit.amount;
	};
	const sum = (list: ResolvedUnit[]) => {
		const totals = new Map<string, number>();
		for (const unit of list) {
			totals.set(unit.info.name, (totals.get(unit.info.name) ?? 0) + value(unit));
		}
		return totals;
	};
	const ofType = (type: string) => {
		return army.units.filter((u) => u.info.type === type);
	};
	const present = (names: string[]) => {
		return new Map(names.map((name) => [name, 1]));
	};

	const core = new Set(townHall ? coreTroops(army, townHall) : []);

	return {
		supportTroops: sum(ofType('Troop').filter((u) => !core.has(u.info.clashId))),
		spells: sum(ofType('Spell')),
		// Which sieges rather than how many
		siege: present(ofType('Siege').map((u) => u.info.name)),
		equipment: present(army.heroes.flatMap((hero) => hero.equipment.map((eq) => eq.name))),
		pets: present(army.heroes.flatMap((hero) => (hero.pet ? [`${hero.pet.name} (${hero.info.name})`] : []))),
		clanCastle: sum(army.ccUnits),
	};
}

/** 1 if the two have any key in common, otherwise 0 */
function sharesAny(a: Map<string, number>, b: Map<string, number>) {
	return a.keys().some((key) => b.has(key)) ? 1 : 0;
}

/**
 * How much of the bigger of two the other shares, i.e. the sum of each key's smaller amount over the bigger total (1 when both are empty).
 *
 * e.g. swapping 2 of 11 spell slots is 9/11.
 *
 * @param min the least total to compare out of, so differences in a small total count for less (the same amounts are always 1)
 */
function overlap(a: Map<string, number>, b: Map<string, number>, min = 0) {
	let shared = 0;
	let totalA = 0;
	let totalB = 0;

	for (const key of new Set([...a.keys(), ...b.keys()])) {
		const amountA = a.get(key) ?? 0;
		const amountB = b.get(key) ?? 0;
		shared += Math.min(amountA, amountB);
		totalA += amountA;
		totalB += amountB;
	}

	const total = Math.max(totalA, totalB);
	return total ? 1 - (total - shared) / Math.max(total, min) : 1;
}

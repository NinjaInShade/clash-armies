import { UnitModel } from '#models/Unit.svelte.ts';
import type { Equipment, Hero, Pet, StaticGameData, TownHall, Unit } from '#shared/gameData.ts';
import type { UnitHome } from '#types';

/*
 * Army share codes are the `army=` param of in-game army links.
 *
 * Example: `h0p9e14_32-2m1p16e4-7i1x5d1x53u3x12-1x135s2x109-1x120`
 *
 * Segments (each optional, in any order):
 * - h: heroes, as `{id}[m{mode}][p{pet}][e{eq1}[_{eq2}]]`
 * - i: clan castle troops/sieges
 * - d: clan castle spells
 * - u: army camp troops/sieges
 * - s: army camp spells
 *
 * Units are `{amount}x{id}`, separated by `-`, with every ID being a clash ID.
 */

const HERO = String.raw`\d+(?:m\d+)?(?:p\d+)?(?:e\d+(?:_\d+)?)?`;
const UNIT = String.raw`\d+x\d+`;
const HEROES = `${HERO}(?:-${HERO})*`;
const UNITS = `${UNIT}(?:-${UNIT})*`;

/**
 * Matches each segment, only as far as its entries are well-formed, so anything else is left unmatched (and flagged).
 */
const ARMY_LINK_SEPARATOR = new RegExp(
	`h(?<heroes>${HEROES})|i(?<castle_units>${UNITS})|d(?<castle_spells>${UNITS})|u(?<units>${UNITS})|s(?<spells>${UNITS})`,
	'g'
);
const ARMY_LINK_HERO_PATTERN = /^(?<hero_id>\d+)(?:m(?<mode>\d+))?(?:p(?<pet_id>\d+))?(?:e(?<eq1>\d+)(?:_(?<eq2>\d+))?)?$/;

/**
 * Bump when the {@link signature} rules change (e.g. {@link CORE_TROOP_PERCENT}), so every army can be regrouped.
 */
export const SIGNATURE_VERSION = 1;

/**
 * Army camp troops taking at least this percentage of the town hall's troop capacity are "core" troops (part of the signature).
 *
 * Changing this changes signatures, so requires bumping {@link SIGNATURE_VERSION}.
 *
 * NOTE: housing space comes from the game data, so a game update changing a troop's housing space can change signatures
 * too (moving armies with that troop near the threshold to a new signature) - treat that like a rules change.
 */
const CORE_TROOP_PERCENT = 25;

/**
 * Army camp troops taking at least this percentage of the town hall's troop capacity, but under {@link CORE_TROOP_PERCENT},
 * are "support" troops (e.g. Healers or Ice Golems), which players vary within the same army (see {@link supportTroops}).
 *
 * Also the core troops of an army without any troop taking {@link CORE_TROOP_PERCENT} (e.g. a mix of many troops),
 * so changing this changes signatures too.
 */
const SUPPORT_TROOP_PERCENT = 10;

export type ShareCodeUnit = { clashId: number; amount: number };
export type ShareCodeHero = {
	clashId: number;
	/** The hero's alternate mode (e.g. ground/air) */
	mode: number | null;
	petClashId: number | null;
	equipmentClashIds: number[];
};
/**
 * A parsed share code.
 *
 * NOTE: IDs are not checked against game data.
 */
export type ShareCode = {
	heroes: ShareCodeHero[];
	/** Army camp troops/sieges */
	units: ShareCodeUnit[];
	/** Army camp spells */
	spells: ShareCodeUnit[];
	/** Clan castle troops/sieges */
	ccUnits: ShareCodeUnit[];
	/** Clan castle spells */
	ccSpells: ShareCodeUnit[];
	/**
	 * Parts of the share code that couldn't be parsed, e.g. a new segment after a game update.
	 *
	 * Parsing carries on regardless (the rest of the army is still parsed), so callers decide what to do with these.
	 */
	unrecognised: string[];
};

export type ResolvedUnit = {
	info: Unit;
	amount: number;
	/**
	 * Housing space of one, at the army's town hall (some units, e.g. squads, take less as they level up).
	 */
	housingSpace: number;
};
export type ResolvedHero = {
	info: Hero;
	mode: number | null;
	pet: Pet | null;
	equipment: Equipment[];
};
/**
 * A parsed share code resolved against game data.
 */
export type ResolvedShareCode = {
	heroes: ResolvedHero[];
	units: ResolvedUnit[];
	ccUnits: ResolvedUnit[];
};

/**
 * An ID the game data doesn't know about, e.g. a new troop after a game update.
 */
export type UnknownId = { type: 'hero' | 'troop' | 'spell' | 'pet' | 'equipment'; clashId: number };

export type ResolveResult = { army: ResolvedShareCode; unknown: [] } | { army: null; unknown: UnknownId[] };

/**
 * What the signature is computed from.
 */
export type ArmyComposition = {
	/** NOTE: should be army-camp units */
	units: ResolvedUnit[];
};

/**
 * Parses an army share code (not a full link) into its parts.
 */
export function parseShareCode(code: string): ShareCode {
	const parsed: ShareCode = { heroes: [], units: [], spells: [], ccUnits: [], ccSpells: [], unrecognised: [] };

	function parseUnits(data: string) {
		return data.split('-').map((item) => {
			const [amount, clashId] = item.split('x').map(Number);
			return { clashId, amount };
		});
	}

	// Segments are matched wherever they are, so track anything around them that wasn't matched
	let consumedTo = 0;

	for (const match of code.matchAll(ARMY_LINK_SEPARATOR)) {
		if (match.index > consumedTo) {
			const unrecognised = code.slice(consumedTo, match.index);
			parsed.unrecognised.push(unrecognised);
		}
		consumedTo = match.index + match[0].length;

		if (match.groups?.heroes) {
			for (const hero of match.groups.heroes.split('-')) {
				const groups = hero.match(ARMY_LINK_HERO_PATTERN)?.groups;
				if (groups) {
					parsed.heroes.push({
						clashId: +groups.hero_id,
						mode: groups.mode ? +groups.mode : null,
						petClashId: groups.pet_id ? +groups.pet_id : null,
						equipmentClashIds: [groups.eq1, groups.eq2].filter(Boolean).map((eq) => +eq),
					});
				}
			}
		} else if (match.groups?.castle_units) {
			parsed.ccUnits.push(...parseUnits(match.groups.castle_units));
		} else if (match.groups?.castle_spells) {
			parsed.ccSpells.push(...parseUnits(match.groups.castle_spells));
		} else if (match.groups?.units) {
			parsed.units.push(...parseUnits(match.groups.units));
		} else if (match.groups?.spells) {
			parsed.spells.push(...parseUnits(match.groups.spells));
		}
	}
	if (consumedTo < code.length) {
		const unrecognised = code.slice(consumedTo);
		parsed.unrecognised.push(unrecognised);
	}

	return parsed;
}

/**
 * Deterministically builds an order-independent share code string.
 */
export function canonicaliseShareCode(code: ShareCode): string {
	function units(list: ShareCodeUnit[]) {
		const merged = mergeAmounts(
			list,
			(u) => u.clashId,
			(u) => u.amount
		);
		return merged
			.toSorted((a, b) => a.key - b.key)
			.map(({ key, amount }) => `${amount}x${key}`)
			.join('-');
	}

	const heroes = code.heroes
		.toSorted((a, b) => a.clashId - b.clashId)
		.map((hero) => {
			let str = String(hero.clashId);
			if (hero.mode !== null) {
				str += `m${hero.mode}`;
			}
			if (hero.petClashId !== null) {
				str += `p${hero.petClashId}`;
			}
			if (hero.equipmentClashIds.length) {
				str += `e${hero.equipmentClashIds.toSorted((a, b) => a - b).join('_')}`;
			}
			return str;
		})
		.join('-');

	const segments: [string, string][] = [
		['h', heroes],
		['i', units(code.ccUnits)],
		['d', units(code.ccSpells)],
		['u', units(code.units)],
		['s', units(code.spells)],
	];
	return segments
		.filter(([_type, body]) => body)
		.map(([type, body]) => `${type}${body}`)
		.join('');
}

/**
 * Resolves a parsed share code against game data.
 *
 * Unknown IDs are reported rather than thrown, so callers can decide what to do.
 * If there are any, `army` is null.
 *
 * @param townHall the army's town hall, for its units' housing space (see {@link ResolvedUnit}).
 * Null when it isn't known (e.g. importing a link), giving their base housing space.
 */
export function resolveShareCode(code: ShareCode, gameData: StaticGameData, townHall: number | null): ResolveResult {
	const { index } = gameData;
	const unknown: UnknownId[] = [];
	const knownTownHall = townHall !== null && index.townHalls.byLevel(townHall) ? townHall : null;

	function troop(u: ShareCodeUnit) {
		const unit = index.troops.byClashId(u.clashId) ?? index.sieges.byClashId(u.clashId);
		if (!unit) {
			unknown.push({ type: 'troop', clashId: u.clashId });
		}
		return unit;
	}

	function spell(u: ShareCodeUnit) {
		const spell = index.spells.byClashId(u.clashId);
		if (!spell) {
			unknown.push({ type: 'spell', clashId: u.clashId });
		}
		return spell;
	}

	function units(list: ShareCodeUnit[], home: UnitHome, find: (u: ShareCodeUnit) => Unit | undefined) {
		return list.flatMap((u) => {
			const info = find(u);
			if (!info) {
				return [];
			}
			const housingSpace = knownTownHall === null ? info.housingSpace : UnitModel.getHousingSpace(info, home, knownTownHall, gameData);
			return [{ info, amount: u.amount, housingSpace }];
		});
	}

	const heroes = code.heroes.flatMap((hero) => {
		const info = index.heroes.byClashId(hero.clashId);
		if (!info) {
			unknown.push({ type: 'hero', clashId: hero.clashId });
		}

		const pet = hero.petClashId !== null ? index.pets.byClashId(hero.petClashId) : null;
		if (hero.petClashId !== null && !pet) {
			unknown.push({ type: 'pet', clashId: hero.petClashId });
		}

		const equipment = hero.equipmentClashIds.flatMap((id) => {
			const eq = index.equipment.byClashId(id);
			if (!eq) {
				unknown.push({ type: 'equipment', clashId: id });
			}
			return eq ?? [];
		});

		return info ? [{ info, mode: hero.mode, pet: pet ?? null, equipment }] : [];
	});

	const army: ResolvedShareCode = {
		heroes,
		units: [...units(code.units, 'armyCamp', troop), ...units(code.spells, 'armyCamp', spell)],
		ccUnits: [...units(code.ccUnits, 'clanCastle', troop), ...units(code.ccSpells, 'clanCastle', spell)],
	};

	if (unknown.length) {
		return { army: null, unknown };
	}
	return { army, unknown: [] };
}

/**
 * Generates a stable army signature string from its core troops and town hall.
 *
 * A signature effectively answers "which army is this?" - useful for grouping many armies down to a single identity.
 *
 * Core troops are army camp troops (clan castle or sieges don't apply) taking at least {@link CORE_TROOP_PERCENT}%
 * of the town hall's troop capacity, so support and filler troops don't count. Without any, they're those taking
 * at least {@link SUPPORT_TROOP_PERCENT}% instead (e.g. an army mixing many troops).
 *
 * Support troops are left out, as they split one army into many (e.g. at 10%, three Ice Golems or an extra Healer makes another army).
 * They're a choice within the army instead (see {@link supportTroops}).
 *
 * It's of the capacity rather than of the troops in the army, as battle share codes only list what was deployed.
 * A quick win leaves troops out, and against what was deployed, that would make the rest look bigger, so
 * a troop could become core only because the attack went well (splitting armies by their outcome).
 *
 * Leaving troops out can still drop a core troop, moving the battle to another army, but at 25% that takes leaving out most of it.
 *
 * Everything else (heroes, spells, siege, clan castle, pets, equipment) is left out, as players
 * change those between attacks while still playing what is "recognisably" the same army.
 *
 * Heroes in particular, as which ones an army has also depends on which are being upgraded (most so at lower town halls),
 * and like other parts only deployed ones are listed, so a quick win can leave a hero out too.
 *
 * Armies with the same signature are treated as the same army.
 *
 * @example "v1:th18:c80" (Super Bowlers)
 */
export function signature(army: ArmyComposition, townHall: Pick<TownHall, 'level' | 'troopCapacity'>): string {
	return `v${SIGNATURE_VERSION}:th${townHall.level}:c${coreTroops(army, townHall).join(',')}`;
}

/**
 * Clash IDs of an army's core troops, sorted (see {@link signature}).
 */
export function coreTroops(army: ArmyComposition, townHall: Pick<TownHall, 'troopCapacity'>): number[] {
	const core = majorUnits(army.units, 'Troop', CORE_TROOP_PERCENT, townHall.troopCapacity);
	return core.length ? core : majorUnits(army.units, 'Troop', SUPPORT_TROOP_PERCENT, townHall.troopCapacity);
}

/**
 * Clash IDs of an army's support troops, sorted - army camp troops taking at least {@link SUPPORT_TROOP_PERCENT}%
 * of the town hall's troop capacity, that aren't core troops (see {@link signature}).
 *
 * @example [7, 58] (Healers and Ice Golems in a Super Bowler army)
 */
export function supportTroops(army: ArmyComposition, townHall: Pick<TownHall, 'troopCapacity'>): number[] {
	const core = new Set(coreTroops(army, townHall));
	return majorUnits(army.units, 'Troop', SUPPORT_TROOP_PERCENT, townHall.troopCapacity).filter((clashId) => !core.has(clashId));
}

/**
 * Computes what's stored about a battle's share code - its signature, and the housing space of its army camp troops (see {@link troopHousing}).
 *
 * NOTE: `signature`is null when the share code has unknown IDs or unrecognised parts, as either could
 * mean the army isn't fully understood (e.g. after a game update), so its signature can't be relied upon.
 */
export function analyseShareCode(code: string, townHall: number, gameData: StaticGameData) {
	const parsedCode = parseShareCode(code);
	const { unrecognised } = parsedCode;
	const { army, unknown } = resolveShareCode(parsedCode, gameData, townHall);
	const thData = gameData.index.townHalls.byLevel(townHall);
	if (!army || unrecognised.length || !thData) {
		return { signature: null, troopHousing: null, unknown, unrecognised };
	}
	return { signature: signature(army, thData), troopHousing: troopHousing(army.units), unknown, unrecognised };
}

/**
 * Housing space taken by army camp troops (not sieges or spells), e.g. to compare against a town hall's troop capacity.
 */
export function troopHousing(units: ResolvedUnit[]) {
	return units.reduce((sum, u) => (u.info.type === 'Troop' ? sum + u.housingSpace * u.amount : sum), 0);
}

/**
 * Default name of an army made from API battles - its core troops, then "with" its support troops (see {@link signature}), each most housing first.
 *
 * Every core troop is named, so armies of a town hall (one per set of core troops) never share a name.
 * Support troops are named while there are fewer than 3 troops named.
 *
 * NOTE: null when there are no such troops (e.g. a heroes-only army). Should be fairly rare.
 *
 * @example "Thrower with Ruin Witch + Healer"
 */
export function apiArmyName(units: ResolvedUnit[], troopCapacity: number): string | null {
	// Clash IDs are only unique per type
	const names = new Map(units.filter((u) => u.info.type === 'Troop').map((u) => [u.info.clashId, u.info.name]));
	const housing = new Map(majorHousing(units, 'Troop', SUPPORT_TROOP_PERCENT, troopCapacity).map((h) => [h.key, h.amount]));
	const byHousing = (clashIds: number[]) => clashIds.toSorted((a, b) => housing.get(b)! - housing.get(a)! || a - b);

	const core = byHousing(coreTroops({ units }, { troopCapacity }));
	if (!core.length) {
		return null;
	}
	const support = byHousing(supportTroops({ units }, { troopCapacity })).slice(0, Math.max(0, 3 - core.length));

	const name = core.map((clashId) => names.get(clashId)).join(' + ');
	return support.length ? `${name} with ${support.map((clashId) => names.get(clashId)).join(' + ')}` : name;
}

/** An army's default name at the given town hall */
export function generatedName(units: ResolvedUnit[], townHall: number, gameData: StaticGameData) {
	const troopCapacity = gameData.index.townHalls.byLevel(townHall)?.troopCapacity ?? 0;
	return apiArmyName(units, troopCapacity) || `Town Hall ${townHall} army`;
}

/**
 * Returns a list of sorted clash IDs (for units of the given type) taking at least
 * `percent` of that type's total housing space, or of `capacity` when that's more.
 */
export function majorUnits(units: ResolvedUnit[], type: Unit['type'], percent: number, capacity = 0) {
	return majorHousing(units, type, percent, capacity)
		.map((h) => h.key)
		.toSorted((a, b) => a - b);
}

/**
 * Housing space per clash ID (`key`), for units of the given type taking at least
 * `percent` of that type's total housing space, or of `capacity` when that's more.
 */
function majorHousing(units: ResolvedUnit[], type: Unit['type'], percent: number, capacity = 0) {
	const housing = mergeAmounts(
		units.filter((u) => u.info.type === type),
		(u) => u.info.clashId,
		(u) => u.housingSpace * u.amount
	);
	const used = housing.reduce((sum, h) => {
		return sum + h.amount;
	}, 0);
	const total = Math.max(used, capacity);
	return housing.filter((h) => {
		if (h.amount <= 0) {
			return false;
		}
		return h.amount * 100 >= total * percent;
	});
}

/**
 * Sums `getAmount` per `getKey`, keeping first-seen order.
 */
function mergeAmounts<T>(items: T[], getKey: (item: T) => number, getAmount: (item: T) => number) {
	const totals = new Map<number, number>();
	for (const item of items) {
		const key = getKey(item);
		const amount = (totals.get(key) ?? 0) + getAmount(item);
		totals.set(key, amount);
	}
	return Array.from(totals).map(([key, amount]) => ({ key, amount }));
}

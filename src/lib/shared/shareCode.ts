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

const ARMY_LINK_SEPARATOR = /h(?<heroes>[^idus]+)|i(?<castle_units>[\d+x-]+)|d(?<castle_spells>[\d+x-]+)|u(?<units>[\d+x-]+)|s(?<spells>[\d+x-]+)/gm;
const ARMY_LINK_HERO_PATTERN = /(?<hero_id>\d+)(?:m(?<mode>\d+))?(?:p(?<pet_id>\d+))?(?:e(?<eq1>\d+)(?:_(?<eq2>\d+))?)?/gm;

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
};

/**
 * Parses an army share code (not a full link) into its parts.
 */
export function parseShareCode(code: string): ShareCode {
	const parsed: ShareCode = { heroes: [], units: [], spells: [], ccUnits: [], ccSpells: [] };

	function parseUnits(data: string) {
		return data
			.split('-')
			.filter(Boolean)
			.map((item) => {
				const [amount, clashId] = item.split('x').map(Number);
				return { clashId, amount };
			});
	}

	for (const match of code.matchAll(ARMY_LINK_SEPARATOR)) {
		if (match.groups?.heroes) {
			for (const hero of match.groups.heroes.split('-').filter(Boolean)) {
				const m = ARMY_LINK_HERO_PATTERN.exec(hero);
				const groups = m?.groups;
				if (groups) {
					parsed.heroes.push({
						clashId: +groups.hero_id,
						mode: groups.mode ? +groups.mode : null,
						petClashId: groups.pet_id ? +groups.pet_id : null,
						equipmentClashIds: [groups.eq1, groups.eq2].filter(Boolean).map((eq) => +eq),
					});
				}
				// Reset lastIndex of regex otherwise you get random `null` results from the `exec`.
				ARMY_LINK_HERO_PATTERN.lastIndex = 0;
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

	return parsed;
}

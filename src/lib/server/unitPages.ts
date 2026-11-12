import type { ArmyFilters } from '#server/api/ArmyAPI.ts';
import type { GameDataIndex } from '#shared/gameData.ts';
import type { UnitPageSegment } from '#shared/utils.ts';

type UnitFilters = Pick<ArmyFilters, 'hero' | 'units' | 'equipments' | 'pets'>;

/**
 * The unit a unit page is for (e.g. `/armies/troops/{slug}`), and the filters for its armies, on top of the page's own query filters.
 *
 * @returns null if there's no such unit
 */
export function unitPageFilters(
	index: GameDataIndex,
	segment: UnitPageSegment,
	slug: string,
	query: UnitFilters
): { name: string; filters: UnitFilters } | null {
	if (segment === 'heroes') {
		const hero = index.heroes.bySlug(slug);
		return hero ? { name: hero.name, filters: { hero: hero.name } } : null;
	}
	if (segment === 'equipment') {
		const equipment = index.equipment.bySlug(slug);
		return equipment ? { name: equipment.name, filters: { equipments: [...(query.equipments ?? []), equipment.id] } } : null;
	}
	if (segment === 'pets') {
		const pet = index.pets.bySlug(slug);
		return pet ? { name: pet.name, filters: { pets: [...(query.pets ?? []), pet.id] } } : null;
	}
	const unit = index[segment].bySlug(slug);
	return unit ? { name: unit.name, filters: { units: [...(query.units ?? []), unit.id] } } : null;
}

import { ArmyModel } from '#models/Army.svelte.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { parseShareCode, resolveShareCode } from '#shared/shareCode.ts';
import { validateArmy } from '#shared/validation.ts';

/*
 * Kept separate from `#client/army.ts` on purpose:
 *
 * `validateArmy` pulls in zod (~100KB gzipped), and `#client/army.ts` is imported by many places, notably
 * `ArmyCard`, so bundling the two together ships extra cost to every page listing armies for example.
 *
 * Importing from a link only happens when creating/editing an army, so this is a separate module scoped
 * only to those purposes.
 */

/**
 * Takes in a clash of clans army link and parses it into clash army units/ccUnits/heroes data.
 */
export function parseLink(fullLink: string, gameData: StaticGameData) {
	const url = new URL(fullLink);
	const link = url.searchParams.get('army');
	if (!link) {
		throw new Error(`Import link "${fullLink}" is invalid`);
	}

	const parsed = parseShareCode(link);
	// The town hall isn't known until the army is made, and only units (not their housing space) are imported
	const { army, unknown } = resolveShareCode(parsed, gameData, null);
	if (!army) {
		const ids = unknown.map(({ type, clashId }) => `${type} "${clashId}"`).join(', ');
		throw new Error(`Import link has unknown IDs: ${ids}`);
	}

	const model = new ArmyModel(gameData);

	for (const hero of army.heroes) {
		const heroName = hero.info.name;
		if (hero.pet) {
			model.addPet(hero.pet, heroName);
		}
		for (const eq of hero.equipment) {
			if (eq.hero !== heroName) {
				throw new Error(`Hero mismatch "${eq.hero}" and "${heroName}"`);
			}
			model.addEquipment(eq);
		}
	}
	for (const unit of army.ccUnits) {
		model.addUnit(unit.info, 'clanCastle', unit.amount);
	}
	for (const unit of army.units) {
		model.addUnit(unit.info, 'armyCamp', unit.amount);
	}

	// TODO: support multiple CCs in armies
	const firstSiege = model.units.find((u) => u.info.type === 'Siege');
	if (firstSiege) {
		model.units = model.units.filter((u) => u.info.type !== 'Siege' || u === firstSiege);
		firstSiege.amount = 1;
	}

	// Ensure imported data is valid
	const modelData = model.getSaveData();

	// TODO: validateArmy() validates *everything* whereas here we only care
	// about certain things like units, so we end up having to "stub" some properties
	modelData.name = 'stub';

	validateArmy(modelData, gameData);

	return model;
}

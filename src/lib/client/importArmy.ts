import { ArmyModel } from '#models/Army.svelte.ts';
import { EquipmentModel } from '#models/Equipment.svelte.ts';
import { PetModel } from '#models/Pet.svelte.ts';
import { UnitModel } from '#models/Unit.svelte.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { parseShareCode, type ShareCodeUnit } from '#shared/shareCode.ts';
import { validateArmy } from '#shared/validation.ts';
import type { UnitHome } from '#types';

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

	const model = new ArmyModel(gameData);
	const parsed = parseShareCode(link);

	function addUnit(data: ShareCodeUnit, type: 'Troop' | 'Spell', housedIn: UnitHome) {
		if (type === 'Troop') {
			const unit = UnitModel.requireTroopByClashID(data.clashId, gameData);
			const modelUnit = model.addUnit(unit, housedIn);
			modelUnit.amount = data.amount;
		} else if (type === 'Spell') {
			const unit = UnitModel.requireSpellByClashID(data.clashId, gameData);
			const modelUnit = model.addUnit(unit, housedIn);
			modelUnit.amount = data.amount;
		}
	}

	for (const hero of parsed.heroes) {
		const heroName = gameData.index.heroes.byClashId(hero.clashId)?.name;
		if (!heroName) {
			throw new Error('Invalid hero ID');
		}
		if (hero.petClashId !== null) {
			const pet = PetModel.requireByClashID(hero.petClashId, gameData);
			model.addPet(pet, heroName);
		}
		for (const eqClashId of hero.equipmentClashIds) {
			const eq = EquipmentModel.requireByClashID(eqClashId, gameData);
			if (eq.hero !== heroName) {
				throw new Error(`Hero mismatch "${eq.hero}" and "${heroName}"`);
			}
			model.addEquipment(eq);
		}
	}
	parsed.ccUnits.forEach((unit) => addUnit(unit, 'Troop', 'clanCastle'));
	parsed.ccSpells.forEach((unit) => addUnit(unit, 'Spell', 'clanCastle'));
	parsed.units.forEach((unit) => addUnit(unit, 'Troop', 'armyCamp'));
	parsed.spells.forEach((unit) => addUnit(unit, 'Spell', 'armyCamp'));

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

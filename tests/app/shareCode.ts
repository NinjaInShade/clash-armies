import { describe, it, beforeAll, afterAll } from 'vitest';
import { parseLink } from '#client/importArmy.ts';
import { Server } from '#server/api/Server.ts';
import { db } from '#server/db.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { parseShareCode } from '#shared/shareCode.ts';
import { assert } from '../testutil';

let gameData: StaticGameData;
let server: Server;

/** An army using every supported code segment */
const FULL_ARMY_CODE = 'h0p9e14_32-2m1p16e4-7i1x5d1x53u3x12-1x135s2x109-1x120';

beforeAll(async function () {
	server = new Server(db);
	await server.init();
	gameData = server.gameData;
});

afterAll(async function () {
	await server.dispose();
});

describe('Share code parsing', function () {
	it('should parse every segment', function () {
		const parsed = parseShareCode(FULL_ARMY_CODE);
		assert.deepEqual(parsed, {
			heroes: [
				// TODO: support parsing mode
				{ clashId: 0, petClashId: 9, equipmentClashIds: [14, 32] },
				{ clashId: 2, petClashId: 16, equipmentClashIds: [4] },
				{ clashId: 7, petClashId: null, equipmentClashIds: [] },
			],
			units: [
				{ clashId: 12, amount: 3 },
				{ clashId: 135, amount: 1 },
			],
			spells: [
				{ clashId: 109, amount: 2 },
				{ clashId: 120, amount: 1 },
			],
			ccUnits: [{ clashId: 5, amount: 1 }],
			ccSpells: [{ clashId: 53, amount: 1 }],
		});
	});

	it('should parse an empty share code', function () {
		const parsed = parseShareCode('');
		assert.deepEqual(parsed, { heroes: [], units: [], spells: [], ccUnits: [], ccSpells: [] });
	});
});

describe('Import from link', function () {
	function buildLink(code: string) {
		return `https://link.clashofclans.com/en?action=CopyArmy&army=${code}`;
	}

	it('should import an army link', function () {
		const link = buildLink(FULL_ARMY_CODE);
		const model = parseLink(link, gameData);

		const unitsWithAmounts = model.units.map((u) => [u.info.name, u.amount]);
		const ccUnitsWithAmounts = model.ccUnits.map((u) => [u.info.name, u.amount]);
		const petsWithHero = model.pets.map((pet) => [pet.info.name, pet.hero]);
		const equipment = model.equipment.map((eq) => eq.info.name);

		assert.deepEqual(unitsWithAmounts, [
			['Valkyrie', 3],
			['Troop Launcher', 1],
			['Ice Block', 2],
			['Totem', 1],
		]);
		assert.deepEqual(ccUnitsWithAmounts, [
			['Balloon', 1],
			['Recall', 1],
		]);
		assert.deepEqual(petsWithHero, [
			['Frosty', 'Barbarian King'],
			['Sneezy', 'Grand Warden'],
		]);
		assert.deepEqual(equipment, ['Spiky Ball', 'Snake Bracelet', 'Eternal Tome']);
	});

	it('should reject unknown IDs', function () {
		assert.throws(() => {
			const link = buildLink('u3x12-1x997');
			parseLink(link, gameData);
		}, 'Expected troop "997"');

		assert.throws(() => {
			const link = buildLink('h99p9u3x12');
			parseLink(link, gameData);
		}, 'Invalid hero ID');
	});

	it('should reject links without an army', function () {
		assert.throws(() => {
			parseLink('https://link.clashofclans.com/en?action=CopyArmy', gameData);
		}, 'is invalid');
	});

	it('should reject equipment on the wrong hero', function () {
		// Equipment 14 (Spiky Ball) belongs to the Barbarian King
		assert.throws(() => {
			const link = buildLink('h1e14u1x0');
			parseLink(link, gameData);
		}, 'Hero mismatch');
	});
});

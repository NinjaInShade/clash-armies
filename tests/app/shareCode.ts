import { describe, it, beforeAll, afterAll } from 'vitest';
import { generateLink } from '#client/army.ts';
import { parseLink } from '#client/importArmy.ts';
import { Server } from '#server/api/Server.ts';
import { db } from '#server/db.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { parseShareCode, resolveShareCode, canonicaliseShareCode, analyseShareCode, signature, supportTroops, apiArmyName } from '#shared/shareCode.ts';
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

function resolveOrFail(code: string, townHall = 18) {
	const parsedCode = parseShareCode(code);
	const { army, unknown } = resolveShareCode(parsedCode, gameData, townHall);
	if (!army) {
		throw new Error(`Code "${code}" did not resolve`);
	}
	assert.deepEqual(unknown, []);
	return army;
}

describe('Share code parsing', function () {
	it('should parse every segment', function () {
		const parsed = parseShareCode(FULL_ARMY_CODE);
		assert.deepEqual(parsed, {
			heroes: [
				{ clashId: 0, mode: null, petClashId: 9, equipmentClashIds: [14, 32] },
				{ clashId: 2, mode: 1, petClashId: 16, equipmentClashIds: [4] },
				{ clashId: 7, mode: null, petClashId: null, equipmentClashIds: [] },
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
			unrecognised: [],
		});
	});

	it('should parse an empty share code', function () {
		const parsed = parseShareCode('');
		assert.deepEqual(parsed, { heroes: [], units: [], spells: [], ccUnits: [], ccSpells: [], unrecognised: [] });
	});

	it('should flag unrecognised parts, still parsing the rest', function () {
		// A new hero option (imaginary "q1"), then a malformed unit ("3") straight before a new segment (imaginary "z1x2")
		const parsed = parseShareCode('h0p9q1u3x12-3z1x2s1x0');
		assert.deepEqual(parsed.unrecognised, ['q1', '-3z1x2']);

		const heroes = parsed.heroes.map((h) => [h.clashId, h.petClashId]);
		assert.deepEqual(heroes, [[0, 9]]);
		assert.deepEqual(parsed.spells, [{ clashId: 0, amount: 1 }]);
	});

	it('should flag a new segment straight after heroes', function () {
		const parsed = parseShareCode('h0p9z1x2u3x12');
		assert.deepEqual(parsed.unrecognised, ['z1x2']);

		const heroes = parsed.heroes.map((h) => [h.clashId, h.petClashId]);
		assert.deepEqual(heroes, [[0, 9]]);
	});

	it('should flag stray separators', function () {
		const parsed = parseShareCode('u3x12--1x7-s1x0');
		assert.deepEqual(parsed.unrecognised, ['--1x7-']);
	});

	it('should flag unrecognised parts at the start and end', function () {
		const parsed = parseShareCode('x1u3x12s');
		assert.deepEqual(parsed.unrecognised, ['x1', 's']);
	});
});

describe('Share code canonicalisation', function () {
	it('should ignore segment, hero, unit and equipment order', function () {
		const codeA = parseShareCode('h1e16_48-0p9e32_14u5x7-3x12s1x120-2x109');
		const codeB = parseShareCode('s2x109-1x120u3x12-5x7h0p9e14_32-1e48_16');
		const canonicalisedCodeA = canonicaliseShareCode(codeA);
		const canonicalisedCodeB = canonicaliseShareCode(codeB);
		assert.equal(canonicalisedCodeA, canonicalisedCodeB);
		assert.equal(canonicalisedCodeA, 'h0p9e14_32-1e16_48u5x7-3x12s2x109-1x120');
	});

	it('should merge the same unit across entries', function () {
		const code = parseShareCode('u1x7-2x12-4x7');
		const canonical = canonicaliseShareCode(code);
		assert.equal(canonical, 'u5x7-2x12');
	});

	it('should keep hero modes and clan castle segments', function () {
		const code = parseShareCode('d1x53i1x5h2m1p16');
		const canonical = canonicaliseShareCode(code);
		assert.equal(canonical, 'h2m1p16i1x5d1x53');
	});

	it('should be stable when canonicalised again', function () {
		const code = parseShareCode(FULL_ARMY_CODE);
		const canonical = canonicaliseShareCode(code);
		const canonicalParsed = parseShareCode(canonical);
		assert.equal(canonicaliseShareCode(canonicalParsed), canonical);
	});
});

describe('Share code resolving', function () {
	it('should resolve units, heroes, pets and equipment', function () {
		const army = resolveOrFail(FULL_ARMY_CODE);

		const unitsWithAmounts = army.units.map((u) => [u.info.name, u.amount]);
		const ccUnitsWithAmounts = army.ccUnits.map((u) => [u.info.name, u.amount]);
		const heroes = army.heroes.map((h) => [h.info.name, h.mode, h.pet?.name ?? null, h.equipment.map((eq) => eq.name)]);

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
		assert.deepEqual(heroes, [
			['Barbarian King', null, 'Frosty', ['Spiky Ball', 'Snake Bracelet']],
			['Grand Warden', 1, 'Sneezy', ['Eternal Tome']],
			['Dragon Duke', null, null, []],
		]);
	});

	it('should report unknown IDs rather than throw', function () {
		const code = parseShareCode('h0p999e14_998-99u3x12-1x997s1x996');
		const resolved = resolveShareCode(code, gameData, 18);
		assert.equal(resolved.army, null);
		assert.sameDeepMembers(resolved.unknown, [
			{ type: 'pet', clashId: 999 },
			{ type: 'equipment', clashId: 998 },
			{ type: 'hero', clashId: 99 },
			{ type: 'troop', clashId: 997 },
			{ type: 'spell', clashId: 996 },
		]);
	});
});

describe('Signature', function () {
	/**
	 * Army comp:
	 * - Army camp:
	 *   - 5 Healer (70 housing)
	 *   - 3 Valkyrie (24 housing)
	 *   - 5 Super Bowler (150 housing)
	 *   - 4 Rage (8 housing)
	 *   - 1 Totem (1 housing)
	 */
	const ARMY = 'h0-1-2-7u5x7-5x80-3x12s4x2-1x120';

	/** A made up town hall, to test the threshold with round numbers */
	const TH_100 = { level: 18, troopCapacity: 100 };

	function signatureOf(code: string, townHall: number | { level: number; troopCapacity: number } = 18) {
		const thData = typeof townHall === 'number' ? gameData.index.townHalls.byLevel(townHall)! : townHall;
		const resolved = resolveOrFail(code, thData.level);
		return signature(resolved, thData);
	}

	it('should compute the signature', function () {
		const armySignature = signatureOf(ARMY);
		assert.equal(armySignature, 'v1:th18:c80');
	});

	it('should include the town hall given', function () {
		const armySignature = signatureOf(ARMY, 17);
		assert.equal(armySignature, 'v1:th17:c80');
	});

	it('should give the same signature when only the clan castle, siege, pets, equipment, hero modes or spells differ', function () {
		// -1 Rage, -1 Totem, +3 Invisibility, + Troop launcher, +2 Balloon (CC), +1 Recall (CC), +1 BK (Spiky Ball, Snake Bracelet + Frosty).
		const ARMY_VARIANT = 'h0p9e14_32-1-2m1-7i2x5d1x53u5x7-5x80-3x12-1x135s3x35-3x2';

		const armySignature = signatureOf(ARMY);
		const variantSignature = signatureOf(ARMY_VARIANT);
		assert.equal(variantSignature, armySignature);
	});

	it('should give the same signature when heroes differ', function () {
		const swappedHero = signatureOf('h0-1-2-4u5x7-5x80-3x12s4x2-1x120'); // Swapped Dragon Duke for Royal Champion
		const missingHero = signatureOf('h0-1-2u5x7-5x80-3x12s4x2-1x120'); // No Dragon Duke (e.g. a quick win)
		assert.equal(swappedHero, signatureOf(ARMY));
		assert.equal(missingHero, signatureOf(ARMY));
	});

	it('should give the same signature when support troops differ', function () {
		const moreValkyries = signatureOf('h0-1-2-7u5x7-5x80-7x12s4x2-1x120'); // 7 Valkyries (56 housing, now support)
		const withIceGolems = signatureOf('h0-1-2-7u5x7-5x80-3x58s4x2-1x120'); // 3 Ice Golems instead of Valkyries
		assert.equal(moreValkyries, signatureOf(ARMY));
		assert.equal(withIceGolems, signatureOf(ARMY));
	});

	it('should give a different signature when core troops differ', function () {
		const armySignature = signatureOf('h0-1-2-7u5x7-5x80-12x12s4x2-1x120'); // 12 Valkyries (96 housing), now become core
		assert.equal(armySignature, 'v1:th18:c12,80');
	});

	it('should use support troops as the core when no troop is core', function () {
		// Barbarian 20, Archer 20, Giant 20, Wall Breaker 8 (filler, under 10%), rest unused (of 100)
		assert.equal(signatureOf('u20x0-20x1-4x3-4x4', TH_100), 'v1:th18:c0,1,3');
	});

	it('should give a hero-only army no core troops', function () {
		const heroOnly = 'h0p9e14_32-1';
		const heroOnlySignature = signatureOf(heroOnly);
		assert.equal(heroOnlySignature, 'v1:th18:c');
	});

	it('should include troops exactly on the 25% threshold', function () {
		const onThreshold = signatureOf('u25x0-1x9-5x3', TH_100); // Barbarian 25, Pekka 25, Giant 25 (75 total)
		const underThreshold = signatureOf('u24x0-1x9-5x3', TH_100); // Barbarian 24, Pekka 25, Giant 25 (74 total)
		assert.equal(onThreshold, 'v1:th18:c0,3,9');
		assert.equal(underThreshold, 'v1:th18:c3,9');
	});

	it("should measure core troops against the town hall's capacity, so troops left undeployed can't make another core", function () {
		// Barbarian 24, Pekka 50 (74 deployed, so Barbarians are 32% of what was deployed, but 24% of the capacity)
		assert.equal(signatureOf('u24x0-2x9', TH_100), 'v1:th18:c9');
		// Over the capacity (e.g. a game update lowering it), it's of the troops instead
		assert.equal(signatureOf('u100x0-8x9', TH_100), 'v1:th18:c0,9');
	});

	it('should exclude the clan castle and sieges', function () {
		const armySignature = signatureOf('h0i3x13-1x135u10x9-1x135');
		assert.equal(armySignature, 'v1:th18:c9');
	});

	it('should merge the same troop across entries before applying the threshold', function () {
		const armySignature = signatureOf('u13x0-2x9-12x0', TH_100); // Pekka 50, then 25 Barbarians split across two entries (25 of 100)
		assert.equal(armySignature, 'v1:th18:c0,9');
	});

	it('should give support troops, leaving out core and filler troops', function () {
		const thData = gameData.index.townHalls.byLevel(18)!;
		assert.deepEqual(supportTroops(resolveOrFail(ARMY), thData), [7]); // Healers (70), not Super Bowlers (150) or Valkyries (24)
		assert.deepEqual(supportTroops(resolveOrFail('u20x0-20x1-4x3-4x4'), { troopCapacity: 100 }), []); // Support troops as the core
	});

	it('should analyse a share code in one go', function () {
		const analysed = analyseShareCode(ARMY, 18, gameData);
		assert.deepEqual(analysed, {
			signature: 'v1:th18:c80',
			// Healers (70), Super Bowlers (150) and Valkyries (24), not heroes, spells or the siege
			troopHousing: 244,
			unknown: [],
			unrecognised: [],
		});
	});

	it('should give null signatures for unknown IDs', function () {
		const analysedUnknown = analyseShareCode('u3x12-1x997', 18, gameData);
		assert.deepEqual(analysedUnknown, {
			signature: null,
			troopHousing: null,
			unknown: [{ type: 'troop', clashId: 997 }],
			unrecognised: [],
		});
	});

	it('should give null signatures for unrecognised parts', function () {
		assert.deepEqual(analyseShareCode(`${ARMY}z1x2`, 18, gameData), {
			signature: null,
			troopHousing: null,
			unknown: [],
			unrecognised: ['z1x2'],
		});
	});

	it("should measure troop housing at the town hall's unit levels", function () {
		// Below TH19 squads are only level 1, where the P.E.K.K.A Titan Squad takes 46 housing, but 44 at level 3
		const squad = gameData.index.troops.byName('P.E.K.K.A Titan Squad')!;
		assert.strictEqual(analyseShareCode(`u2x${squad.clashId}`, 18, gameData).troopHousing, 92);
		assert.strictEqual(analyseShareCode(`u2x${squad.clashId}`, 19, gameData).troopHousing, 88);
	});
});

describe('API army name', function () {
	function nameOf(code: string, troopCapacity = gameData.index.townHalls.byLevel(18)!.troopCapacity) {
		const resolved = resolveOrFail(code);
		return apiArmyName(resolved.units, troopCapacity);
	}

	it('should name an army by its core troops, then "with" its support troops, most housing first', function () {
		// Super Bowler 150 (core), Healer 70 (support), Valkyrie 24 (under 10%), Rage and Totem (spells)
		const armyName = nameOf('h0-1-2-7u5x7-5x80-3x12s4x2-1x120');
		assert.equal(armyName, 'Super Bowler with Healer');
	});

	it('should name support troops up to 3 troops, breaking housing ties by clash ID', function () {
		// P.E.K.K.A 50 (core), Barbarian 15, Giant 15, Archer 14 (support, of a made up capacity of 94)
		const armyName = nameOf('u2x9-3x3-15x0-14x1', 94);
		assert.equal(armyName, 'P.E.K.K.A with Barbarian + Giant');
	});

	it('should name every core troop, even over 3', function () {
		// 25 each of P.E.K.K.A, Giant, Barbarian and Archer (all core, of a made up capacity of 100)
		const armyName = nameOf('u1x9-5x3-25x0-25x1', 100);
		assert.equal(armyName, 'Barbarian + Archer + Giant + P.E.K.K.A');
	});

	it('should name armies of the same troops apart by their core troops', function () {
		// P.E.K.K.A 50, and Giant 20 (support) or 30 (core), of a made up capacity of 100
		assert.equal(nameOf('u2x9-4x3', 100), 'P.E.K.K.A with Giant');
		assert.equal(nameOf('u2x9-6x3', 100), 'P.E.K.K.A + Giant');
	});

	it('should leave out the clan castle and sieges', function () {
		const armyName = nameOf('h0i3x13-1x135u10x9-1x135');
		assert.equal(armyName, 'P.E.K.K.A');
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

	it('should round trip through generateLink', function () {
		const link = buildLink(FULL_ARMY_CODE);
		const model = parseLink(link, gameData);
		const generated = generateLink(model);
		const exported = new URL(generated).searchParams.get('army')!;

		// TODO: bare heroes and hero modes aren't currently supported in an army model
		const original = parseShareCode(FULL_ARMY_CODE);
		original.heroes = original.heroes.filter((h) => h.petClashId !== null || h.equipmentClashIds.length).map((h) => ({ ...h, mode: null }));

		const roundTripped = parseShareCode(exported);

		const canonicalisedCodeRoundTripped = canonicaliseShareCode(roundTripped);
		const canonicalisedCodeOriginal = canonicaliseShareCode(original);

		assert.equal(canonicalisedCodeRoundTripped, canonicalisedCodeOriginal);
	});

	it('should reject unknown IDs', function () {
		assert.throws(() => {
			const link = buildLink('h0p999e998-99u3x12-1x997s1x996');
			parseLink(link, gameData);
		}, 'Import link has unknown IDs: pet "999", equipment "998", hero "99", troop "997", spell "996"');
	});

	it('should ignore unrecognised parts', function () {
		const link = buildLink('z1x2u3x12');
		const model = parseLink(link, gameData);
		const unitsWithAmounts = model.units.map((u) => [u.info.name, u.amount]);
		assert.deepEqual(unitsWithAmounts, [['Valkyrie', 3]]);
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

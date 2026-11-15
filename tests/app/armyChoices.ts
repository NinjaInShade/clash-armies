import { describe, it, beforeAll, afterAll } from 'vitest';
import { ArmyModel } from '#models/Army.svelte.ts';
import { isChoiceShown } from '#server/api/LiveMetaAPI.ts';
import { Server } from '#server/api/Server.ts';
import { DEFAULT_API_ARMY_CONFIG } from '#server/clash/archetypeScoring.ts';
import {
	analyseChoices,
	armyOptions,
	hasFullCastleSpells,
	hasFullHeroes,
	hasNearFullTroops,
	pickOption,
	recommendBattles,
	spellSet,
	type ChoiceBattle,
} from '#server/clash/armyChoices.ts';
import { db } from '#server/db.ts';
import { parseShareCode, resolveShareCode } from '#shared/shareCode.ts';
import { assert } from '../testutil';

// Real, complete TH18 armies (A carries its siege in the army camp, B in the clan castle)
const ARMY_A = 'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5';
const ARMY_B = 'h0p8e14_8-1p9e48_39-2p7e24_19-7p4e60_52i1x75-1x1-1x57-1x64-1x109d1x9-3x109u4x1-7x147-1x58-1x97-3x123-1x28-2x82s2x120-2x98-1x2-1x5-1x17-1x35';
// Army A, having only cast one spell (e.g. a quick win)
const ARMY_A_FEW_SPELLS = ARMY_A.replace(/s.*$/, 's1x109');
// Army A, having only cast one of its clan castle spells
const ARMY_A_FEW_CASTLE_SPELLS = ARMY_A.replace('d1x53-1x70', 'd1x53');
// Army A, having left its Healers undeployed (e.g. a quick win)
const ARMY_A_FEW_TROOPS = ARMY_A.replace('u3x12-5x7-', 'u3x12-');
// Army A, having only deployed three of its heroes (no Dragon Duke)
const ARMY_A_FEW_HEROES = ARMY_A.replace('-7p4e52_60', '');

const CONFIG = { ...DEFAULT_API_ARMY_CONFIG, minChoiceShare: 0.1, minStatBattles: 20, minStatPlayers: 10 };

describe('Army choices', function () {
	let server: Server;
	let playerIndex = 0;

	/** A battle, by a new player unless given one */
	function battle(code: string, stars: number, attackerTag = `#PLAYER${playerIndex++}`): ChoiceBattle {
		const parsedCode = parseShareCode(code);
		const army = resolveShareCode(parsedCode, server.gameData, 18).army!;
		return { army, stars, attackerTag };
	}

	/** `count` battles of an army, the first `threeStars` of them 3-starred */
	function battles(code: string, count: number, threeStars: number) {
		return Array.from({ length: count }, (_, i) => {
			return battle(code, i < threeStars ? 3 : 2);
		});
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
	});

	afterAll(async function () {
		await server.dispose();
	});

	describe('Spell set', function () {
		function spellSetOf(code: string) {
			const parsedCode = parseShareCode(code);
			const army = resolveShareCode(parsedCode, server.gameData, 18).army!;
			return spellSet(army);
		}

		it('should give the main spells, sorted', function () {
			// Ice Block 2, Totem 1, Rage 4, Invisibility 1, Revive 2, Freeze 1 (11 total)
			assert.deepEqual(spellSetOf(ARMY_A), [2]);
			// Invisibility 3, Rage 6 (9 total)
			assert.deepEqual(spellSetOf('s3x35-3x2'), [2, 35]);
		});

		it('should include spells exactly on the 25% threshold', function () {
			assert.deepEqual(spellSetOf('s1x0-3x5'), [0, 5]); // Lightning 1, Freeze 3
			assert.deepEqual(spellSetOf('s1x0-4x5'), [5]); // Lightning 1, Freeze 4
		});

		it('should exclude clan castle spells', function () {
			assert.deepEqual(spellSetOf('d3x0s1x5'), [5]);
		});

		it('should be empty without spells', function () {
			assert.deepEqual(spellSetOf('h0p9e14_32-1'), []);
		});
	});

	describe('Picking an option', function () {
		/** By default, each player has the same 3-star rate (that of the option) */
		const buildOption = (key: string, battles: number, threeStars: number, players = battles, playerThreeStarRateSum = (threeStars / battles) * players) => {
			return { key, names: [key], battles, threeStars, players, playerThreeStarRateSum };
		};

		it('should pick the best 3-star rate among common options', function () {
			const options = [buildOption('popular', 100, 50), buildOption('better', 40, 32), buildOption('rare and perfect', 19, 19)];
			assert.strictEqual(pickOption(options, 159, CONFIG), 'better');
		});

		it('should keep the most used unless another is clearly better', function () {
			// 55% vs 50%, but over 40 battles that could well be luck (its lower bound is under 50%)
			const options = [buildOption('popular', 100, 50), buildOption('slightly better', 40, 22)];
			assert.strictEqual(pickOption(options, 140, CONFIG), 'popular');
		});

		it('should judge options over players, not battles', function () {
			// 55% vs 50% over 400 battles is clear (its lower bound is over 50%), but those are from only 40 players
			const options = [buildOption('popular', 1000, 500, 100), buildOption('slightly better', 400, 220, 40)];
			assert.strictEqual(pickOption(options, 1400, CONFIG), 'popular');
		});

		it("should judge options by the average player's 3-star rate", function () {
			// 80% over battles, but from a few players playing it a lot: the average player 3-stars 50% with it
			const options = [buildOption('popular', 100, 60), buildOption('specialists', 50, 40, 20, 10)];
			assert.strictEqual(pickOption(options, 150, CONFIG), 'popular');
		});

		it('should leave out options used by too few players', function () {
			const options = [buildOption('popular', 100, 50), buildOption('better', 40, 32, 4)];
			assert.strictEqual(pickOption(options, 140, CONFIG), 'popular');
		});

		it('should leave out options under minChoiceShare', function () {
			// 30 of 400 battles is 7.5%
			const options = [buildOption('popular', 370, 185), buildOption('niche', 30, 30)];
			assert.strictEqual(pickOption(options, 400, CONFIG), 'popular');
		});

		it('should fall back to the most used when no option is common enough', function () {
			const options = [buildOption('most used', 10, 2), buildOption('other', 5, 5)];
			assert.strictEqual(pickOption(options, 15, CONFIG), 'most used');
		});

		it('should pick nothing without options', function () {
			assert.isNull(pickOption([], 0, CONFIG));
		});
	});

	describe('Choices', function () {
		it('should count each choice, judging spells on battles that cast every spell only', function () {
			const choices = analyseChoices([...battles(ARMY_A, 2, 1), ...battles(ARMY_A_FEW_SPELLS, 3, 3), ...battles(ARMY_B, 1, 0)], 18, server.gameData, CONFIG);
			const byKey = new Map(choices.map((choice) => [choice.key, choice]));

			const spells = byKey.get('spells')!;
			assert.strictEqual(spells.battles, 3);
			assert.strictEqual(
				spells.options.reduce((sum, o) => sum + o.battles, 0),
				3
			);

			assert.strictEqual(byKey.get('equipment:Barbarian King')!.battles, 6);
			const kingEquipment = [14, 32].map((id) => server.gameData.index.equipment.byClashId(id)!.name).toSorted();
			assert.deepInclude(byKey.get('equipment:Barbarian King')!.options, {
				key: kingEquipment.join(' + '),
				names: kingEquipment,
				battles: 5,
				threeStars: 4,
				players: 5,
			});

			const siege = byKey.get('siege')!;
			assert.deepEqual(
				siege.options.map((o) => [o.key, o.battles]),
				[
					[server.gameData.index.sieges.byClashId(135)!.name, 5],
					[server.gameData.index.sieges.byClashId(75)!.name, 1],
				]
			);

			const clanCastle = byKey.get('clanCastle')!;
			assert.isTrue(clanCastle.multiple);
			assert.isNull(clanCastle.pick);
			assert.isAbove(
				clanCastle.options.reduce((sum, o) => sum + o.battles, 0),
				clanCastle.battles
			);
		});

		it('should count support troops, judged on battles that deployed every troop only', function () {
			const choices = analyseChoices([...battles(ARMY_A, 2, 1), ...battles(ARMY_A_FEW_TROOPS, 3, 3)], 18, server.gameData, CONFIG);
			const troops = choices.find((choice) => choice.key === 'troops')!;
			// Healers, not Super Bowlers (core) or Ice Golems and Valkyries (under 10%)
			const healer = server.gameData.index.troops.byClashId(7)!.name;
			assert.deepEqual(troops.options, [{ key: healer, names: [healer], battles: 2, threeStars: 1, players: 2 }]);
			assert.strictEqual(troops.battles, 2);
		});

		it('should count each clan castle spell, judged on battles that cast every one only', function () {
			const choices = analyseChoices(
				[...battles(ARMY_A, 2, 1), ...battles(ARMY_A_FEW_CASTLE_SPELLS, 3, 3), ...battles(ARMY_B, 1, 0)],
				18,
				server.gameData,
				CONFIG
			);
			const castleSpells = choices.find((choice) => choice.key === 'clanCastleSpells')!;

			const { spells } = server.gameData.index;
			assert.strictEqual(castleSpells.battles, 3);
			assert.isTrue(castleSpells.multiple);
			assert.isNull(castleSpells.pick);
			assert.sameDeepMembers(
				castleSpells.options.map((o) => [o.key, o.battles]),
				[
					[spells.byClashId(53)!.name, 2],
					[spells.byClashId(70)!.name, 2],
					[spells.byClashId(9)!.name, 1],
					[spells.byClashId(109)!.name, 1],
				]
			);
		});

		it('should count hero sets, judged on battles that deployed as many heroes as the town hall allows only', function () {
			const choices = analyseChoices([...battles(ARMY_A, 2, 1), ...battles(ARMY_A_FEW_HEROES, 3, 3), ...battles(ARMY_B, 1, 0)], 18, server.gameData, CONFIG);
			const heroes = choices.find((choice) => choice.key === 'heroes')!;

			assert.strictEqual(heroes.battles, 3);
			assert.isFalse(heroes.multiple);
			assert.deepEqual(
				heroes.options.map((o) => [o.key, o.battles, o.threeStars]),
				[['Barbarian King + Archer Queen + Grand Warden + Dragon Duke', 3, 1]]
			);
		});

		it('should only have pet choices at town halls with pets unlocked', function () {
			const petKeys = (townHall: number) => {
				const choices = analyseChoices(battles(ARMY_A, 1, 1), townHall, server.gameData, CONFIG);
				return choices.map((choice) => choice.key).filter((key) => key.startsWith('pet:'));
			};
			assert.lengthOf(petKeys(14), 4, 'one per hero');
			// Otherwise every hero would have a pet choice of only "None"
			assert.isEmpty(petKeys(13));
		});

		it("should only show the choices of heroes used in enough of the army's battles", function () {
			const config = { minStatBattles: 20 };
			// 76 of 20,952 battles (0.4%), i.e. a hero a few players swap in, which no shown hero set has
			assert.isFalse(isChoiceShown({ key: 'equipment:Royal Champion', battles: 76 }, 20_952, config));
			assert.isFalse(isChoiceShown({ key: 'pet:Royal Champion', battles: 76 }, 20_952, config));
			assert.isTrue(isChoiceShown({ key: 'equipment:Royal Champion', battles: 210 }, 20_952, config), '1%');
			// Others only need enough battles, as they're judged on some battles only (e.g. spells on those casting every spell)
			assert.isTrue(isChoiceShown({ key: 'spells', battles: 76 }, 20_952, config));
			assert.isFalse(isChoiceShown({ key: 'spells', battles: 19 }, 20_952, config));
		});

		it('should keep a stable order: support troops, spells, siege, clan castle troops and spells, heroes, then per hero', function () {
			const keys = analyseChoices(battles(ARMY_A, 1, 1), 18, server.gameData, CONFIG).map((choice) => choice.key);
			assert.deepEqual(keys.slice(0, 6), ['troops', 'spells', 'siege', 'clanCastle', 'clanCastleSpells', 'heroes']);
			assert.isTrue(keys.slice(6).every((key) => key.startsWith('equipment:') || key.startsWith('pet:')));
		});
	});

	describe("An army's options", function () {
		it('should give every option of an army, deployed in full or not', function () {
			const options = armyOptions(battle(ARMY_A_FEW_SPELLS, 0).army, 18, server.gameData);
			const byKey = new Map(analyseChoices([battle(ARMY_A, 0)], 18, server.gameData, CONFIG).map((choice) => [choice.key, choice.options[0].key]));

			// A battle's spells are only known when every spell is cast, but a saved army is everything brought
			assert.deepEqual(options.spells, [server.gameData.index.spells.byClashId(109)!.name]);
			assert.deepEqual(options.siege, [byKey.get('siege')]);
			assert.deepEqual(options['equipment:Barbarian King'], [byKey.get('equipment:Barbarian King')]);
			assert.lengthOf(options.clanCastle, 2);
		});

		it('should give the same options for an army saved from a battle', function () {
			const { army } = battle(ARMY_A, 0);
			const model = ArmyModel.fromResolvedShareCode(army, server.gameData);
			model.townHall = 18;
			assert.deepEqual(armyOptions(model.toResolvedShareCode(), 18, server.gameData), armyOptions(army, 18, server.gameData));
		});
	});

	describe('Recommended battle', function () {
		it('should prefer the battle matching the best-performing choices', function () {
			// A is played more, but B's choices win more
			const all = [...battles(ARMY_A, 40, 16), ...battles(ARMY_B, 25, 23)];
			const choices = analyseChoices(all, 18, server.gameData, CONFIG);
			const [best] = recommendBattles(all, choices, 18, server.gameData);
			assert.isAtLeast(all.indexOf(best), 40);
		});

		it('should match the main picks (support troops, heroes, spells, siege) before any others', function () {
			const otherSpells = ARMY_A.replace(/s.*$/, ARMY_B.match(/s.*$/)![0]);
			const otherEquipment = ARMY_A.replace('h0p9e14_32-1p16e16_48', 'h0p9e14_8-1p16e48_39');
			// Most battles use A's spells and A's equipment, but no complete battle uses both
			const all = [...battles(otherSpells, 25, 0), ...battles(otherEquipment, 25, 0), ...battles(ARMY_A_FEW_TROOPS, 30, 0)];
			const choices = analyseChoices(all, 18, server.gameData, CONFIG);
			const pickOf = (key: string) => choices.find((choice) => choice.key === key)!.pick;
			const optionOf = (index: number, key: string) =>
				analyseChoices([all[index]], 18, server.gameData, CONFIG).find((choice) => choice.key === key)!.options[0].key;
			assert.strictEqual(pickOf('spells'), optionOf(25, 'spells'));
			assert.strictEqual(pickOf('equipment:Barbarian King'), optionOf(0, 'equipment:Barbarian King'));
			assert.strictEqual(pickOf('equipment:Archer Queen'), optionOf(0, 'equipment:Archer Queen'));

			// Matching the spells is worth more than matching two heroes' equipment
			const [best] = recommendBattles(all, choices, 18, server.gameData);
			assert.isAtLeast(all.indexOf(best), 25);
			assert.isBelow(all.indexOf(best), 50);
		});

		it('should not count battles missing a clan castle spell as complete', function () {
			const all = [...battles(ARMY_A_FEW_CASTLE_SPELLS, 30, 30), ...battles(ARMY_A, 25, 10)];
			const choices = analyseChoices(all, 18, server.gameData, CONFIG);
			const recommended = recommendBattles(all, choices, 18, server.gameData);
			assert.lengthOf(recommended, 25);
			assert.isTrue(recommended.every((b) => all.indexOf(b) >= 30));
		});

		it('should count town halls without clan castle spells as complete', function () {
			const th = (level: number) => server.gameData.index.townHalls.byLevel(level)!;
			const townHall = server.gameData.townHalls.find((data) => data.ccSpellCapacity === 0 && data.ccTroopCapacity > 0)!;
			const armyOf = (code: string) => resolveShareCode(parseShareCode(code), server.gameData, 18).army!;
			assert.isTrue(hasFullCastleSpells(armyOf('u1x0'), th(townHall.level)));
			assert.isFalse(hasFullCastleSpells(armyOf('u1x0'), th(18)));
		});

		it('should only consider complete battles when there are enough', function () {
			// The incomplete battles win every time, so their (single) spell would otherwise be picked
			const all = [...battles(ARMY_A_FEW_SPELLS, 30, 30), ...battles(ARMY_A, 25, 10)];
			const choices = analyseChoices(all, 18, server.gameData, CONFIG);
			const recommended = recommendBattles(all, choices, 18, server.gameData);
			assert.lengthOf(recommended, 25);
			assert.isTrue(recommended.every((b) => all.indexOf(b) >= 30));
		});

		it('should not count battles missing a hero as complete', function () {
			const all = [...battles(ARMY_A_FEW_HEROES, 30, 30), ...battles(ARMY_A, 25, 10)];
			const choices = analyseChoices(all, 18, server.gameData, CONFIG);
			const recommended = recommendBattles(all, choices, 18, server.gameData);
			assert.lengthOf(recommended, 25);
			assert.isTrue(recommended.every((b) => all.indexOf(b) >= 30));
		});

		it("should count heroes against the town hall's hero slots", function () {
			const heroesOf = (code: string) => resolveShareCode(parseShareCode(code), server.gameData, 18).army!;
			const th = (level: number) => server.gameData.index.townHalls.byLevel(level)!;
			// TH12 unlocks 4 heroes, but only has 3 slots
			assert.isTrue(hasFullHeroes(heroesOf('h0-1-2'), th(12)));
			assert.isFalse(hasFullHeroes(heroesOf('h0-1'), th(12)));
			assert.isTrue(hasFullHeroes(heroesOf('h0'), th(8)));
			assert.isFalse(hasFullHeroes(heroesOf('h0-1-2'), th(13)));
		});

		it('should count battles leaving out a few troops as deploying nearly every troop', function () {
			const th18 = server.gameData.index.townHalls.byLevel(18)!;
			const armyOf = (code: string) => resolveShareCode(parseShareCode(code), server.gameData, 18).army!;
			assert.isTrue(hasNearFullTroops(armyOf(ARMY_A), th18));
			// Without its 2 Ice Golems (30 of 352 housing)
			assert.isTrue(hasNearFullTroops(armyOf(ARMY_A.replace('-2x58-', '-')), th18));
			// Without its 5 Healers (70 of 352 housing)
			assert.isFalse(hasNearFullTroops(armyOf(ARMY_A_FEW_TROOPS), th18));
		});

		it('should fall back to battles deploying nearly every troop with too few complete ones', function () {
			// The part-deployed battles win every time, and are the most used
			const all = [...battles(ARMY_A_FEW_TROOPS, 10, 10), ...battles(ARMY_A_FEW_SPELLS, 5, 5), ...battles(ARMY_A, 2, 1)];
			const choices = analyseChoices(all, 18, server.gameData, CONFIG);
			const recommended = recommendBattles(all, choices, 18, server.gameData);
			assert.lengthOf(recommended, 7);
			assert.isTrue(recommended.every((b) => all.indexOf(b) >= 10));
		});
	});
});

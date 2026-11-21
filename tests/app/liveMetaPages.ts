import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, beforeAll, afterAll } from 'vitest';
import { UnitModel } from '#models/Unit.svelte.ts';
import { Server } from '#server/api/Server.ts';
import { DEFAULT_API_ARMY_CONFIG } from '#server/clash/archetypeScoring.ts';
import { db } from '#server/db.ts';
import { analyseShareCode } from '#shared/shareCode.ts';
import { DAY, HOUR } from '#shared/utils.ts';
import { assert, createReq, createUsers, makeData, USER } from '../testutil';

// A real TH18 army
const ARMY = 'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5';
/** The same army, casting 11 Poison spells instead (still full spell housing) */
const ARMY_POISON = ARMY.replace(/s.*$/, 's11x9');
/** The same army, with Barbarians instead of Archers */
const ARMY_BARBARIANS = ARMY.replace('-3x1s', '-3x0s');

describe('Live meta pages', function () {
	let server: Server;
	let req: RequestEvent;

	const NOW = new Date();
	let battleIndex = 0;

	let userArmyId: number;
	/** Archetype IDs, by rank */
	let first: number;
	let second: number;
	let third: number;

	async function createArchetype(name: string) {
		const { insertId } = await server.db
			.insertInto('api_archetypes')
			.values({ signature: `test:pages:${name}`, townHall: 18 })
			.executeTakeFirstOrThrow();
		return Number(insertId);
	}

	async function addBattles(archetypeId: number, battles: number, threeStars: number, shareCode = ARMY, defenderTh = 18) {
		const rows = Array.from({ length: battles }, (_, i) => {
			battleIndex++;
			return {
				attackerTag: `#PAGES${battleIndex}`,
				// Over a day ago, as battles per day leave out the latest (incomplete) day
				battleAt: new Date(+NOW - DAY - HOUR - i * 1000),
				defenderTag: '#DEFENDER',
				shareCode,
				troopHousing: analyseShareCode(shareCode, 18, server.gameData).troopHousing,
				archetypeId,
				attackerTh: 18,
				defenderTh,
				leagueTier: 36,
				battleType: 2,
				stars: i < threeStars ? 3 : 2,
				destruction: 100,
				durationSec: 120,
			};
		});
		await server.db.insertInto('api_battles').values(rows).execute();
	}

	async function armyIdOf(archetypeId: number) {
		const row = await server.db.selectFrom('api_archetypes').where('id', '=', archetypeId).select('armyId').executeTakeFirstOrThrow();
		return row.armyId!;
	}

	async function cleanUp() {
		await server.db.deleteFrom('api_archetype_scores').execute();
		await server.db.deleteFrom('api_battles').execute();
		await server.db.deleteFrom('api_archetypes').execute();
		await server.db.deleteFrom('army_units').execute();
		await server.db.deleteFrom('armies').execute();
		// Other tests' players would decide the outage guard
		await server.db.deleteFrom('api_players').execute();
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		await createUsers(server);
		req = createReq(USER, server);
		await cleanUp();

		server.liveMeta.config = { ...DEFAULT_API_ARMY_CONFIG, proTierFloors: {}, minNearFullTroopBattles: 1, minPlayers: 1, maxListSize: 2 };

		userArmyId = await server.army.saveArmy(
			req,
			makeData({
				name: 'pages user army',
				townHall: 18,
				units: [{ home: 'armyCamp', unitId: UnitModel.requireTroopByName('Barbarian', server.gameData).id, amount: 10 }],
			})
		);

		[first, second, third] = await Promise.all(['first', 'second', 'third'].map(createArchetype));
		await addBattles(first, 20, 20);
		// A smaller version, which doesn't change its best
		await addBattles(first, 3, 3, ARMY_POISON);
		await addBattles(second, 20, 15, ARMY_BARBARIANS);
		// Ranked 3rd, so not listed
		await addBattles(third, 20, 10);
		await server.liveMeta.runListing(NOW);
		server.sitemap.invalidate();
	});

	afterAll(async function () {
		await cleanUp();
		await server.dispose();
	});

	it('should list a town hall in rank order, with its stats', async function () {
		const { armies, total } = await server.liveMeta.getListing(req, { townHall: 18 });
		assert.strictEqual(total, 2);
		assert.deepEqual(
			armies.map((army) => army.id),
			[await armyIdOf(first), await armyIdOf(second)]
		);
		assert.isTrue(armies.every((army) => army.source === 'api'));

		// Beside its town hall's 3-star rate (48 of 63 battles, the unlisted third's included)
		assert.deepEqual(armies[1].listingStats, {
			rank: 2,
			battles: 20,
			threeStarRate: 0.75,
			townHallThreeStarRate: 48 / 63,
			avgDestruction: 100,
			legendLeague: false,
			players: 20,
			mostUsed: false,
			sameTownHallThreeStarRate: null,
		});
		assert.include(armies[0].listingStats, { rank: 1, mostUsed: true, townHallThreeStarRate: 48 / 63 }, 'has the most battles (23)');
	});

	it('should paginate a listing', async function () {
		const { armies, total } = await server.liveMeta.getListing(req, { townHall: 18, limit: 1, page: 2 });
		assert.strictEqual(total, 2);
		assert.deepEqual(
			armies.map((army) => army.listingStats?.rank),
			[2]
		);
	});

	it('should give an empty listing for town halls without armies', async function () {
		assert.deepEqual(await server.liveMeta.getListing(req, { townHall: 17 }), { armies: [], total: 0 });
	});

	it('should only show API armies on live meta listings, and community armies on community ones', async function () {
		const { armies: listing } = await server.liveMeta.getListing(req, { townHall: 18 });
		assert.notInclude(
			listing.map((army) => army.id),
			userArmyId
		);

		const { armies: community } = await server.army.getArmies(req, { townHall: 18 });
		assert.deepEqual(
			community.map((army) => army.id),
			[userArmyId]
		);
	});

	it('should filter a listing by what its armies use', async function () {
		const { index } = server.gameData;
		const archer = index.troops.byName('Archer')!.id;
		const barbarian = index.troops.byName('Barbarian')!.id;

		const archers = await server.liveMeta.getListing(req, { townHall: 18, units: [archer] });
		assert.strictEqual(archers.total, 1);
		assert.deepEqual(
			archers.armies.map((army) => army.listingStats?.rank),
			[1]
		);

		// Keeping its rank, rather than renumbering
		const barbarians = await server.liveMeta.getListing(req, { units: [barbarian] });
		assert.deepEqual(
			barbarians.armies.map((army) => army.id),
			[await armyIdOf(second)]
		);
		assert.strictEqual(barbarians.armies[0].listingStats?.rank, 2);

		const none = await server.liveMeta.getListing(req, { units: [archer, barbarian] });
		assert.deepEqual(none, { armies: [], total: 0 });
	});

	it('should ignore filters that only apply to community armies', async function () {
		// As a page passes them, parsed from its URL
		const query = server.army.parseArmyListQuery(new URLSearchParams({ hasGuide: 'true', tags: 'Farming' }));
		assert.include(query, { hasGuide: true });
		const { total } = await server.liveMeta.getListing(req, { ...query, townHall: 18 });
		assert.strictEqual(total, 2);
	});

	it('should list several town halls best score first, and a town hall in rank order', async function () {
		const { score } = await server.db.selectFrom('api_archetype_scores').where('archetypeId', '=', first).select('score').executeTakeFirstOrThrow();
		await server.db
			.updateTable('api_archetype_scores')
			.where('archetypeId', '=', second)
			.set({ score: score + 0.01 })
			.execute();
		try {
			const all = await server.liveMeta.getListing(req);
			assert.deepEqual(
				all.armies.map((army) => army.id),
				[await armyIdOf(second), await armyIdOf(first)]
			);
			const townHall = await server.liveMeta.getListing(req, { townHall: 18 });
			assert.deepEqual(
				townHall.armies.map((army) => army.id),
				[await armyIdOf(first), await armyIdOf(second)]
			);
		} finally {
			await server.liveMeta.runListing(NOW);
		}
	});

	it("should say when a town hall's battles are all from Legend League", async function () {
		const config = server.liveMeta.config;
		// Every battle here is at Legend I (tier 36), so they all still count
		server.liveMeta.config = { ...config, proTierFloors: { 18: 36 } };
		try {
			await server.liveMeta.runListing(NOW);
			const { armies } = await server.liveMeta.getListing(req, { townHall: 18 });
			assert.isTrue(armies.every((army) => army.listingStats?.legendLeague));
			const stats = await server.liveMeta.getArmyStats(await armyIdOf(first), NOW);
			assert.isTrue(stats?.legendLeague);
		} finally {
			server.liveMeta.config = config;
			await server.liveMeta.runListing(NOW);
		}
	});

	it("should give each town hall's best army, with its usage over time", async function () {
		const leaders = await server.liveMeta.getTownHallLeaders(req);
		assert.deepEqual(
			leaders.map(({ army }) => army.id),
			[await armyIdOf(first)]
		);
		const [{ army, dailyUsage }] = leaders;
		assert.include(army.listingStats, { rank: 1, battles: 23, mostUsed: true });
		assert.isEmpty(dailyUsage, 'the town hall has too few battles to give a share');
	});

	it('should summarise the town halls with listings, what their armies use, and the battles this week', async function () {
		const { townHalls, listedArmies, used, battlesThisWeek, trackedPlayers } = server.liveMeta.summary;
		assert.deepEqual(townHalls, [18]);
		assert.strictEqual(listedArmies, 2);
		assert.strictEqual(battlesThisWeek, 63);
		assert.strictEqual(trackedPlayers, 0);

		assert.deepEqual(used.heroes, ['Barbarian King', 'Archer Queen', 'Grand Warden', 'Dragon Duke']);
		assert.includeMembers(used.troops, ['Archer', 'Barbarian']);
		assert.notInclude(used.troops, 'Goblin');
		assert.isNotEmpty(used.spells);
		assert.isNotEmpty(used.sieges);
		assert.isNotEmpty(used.equipment);
		assert.isNotEmpty(used.pets);
	});

	it('should have live meta pages in the sitemap, and API armies only while listed', async function () {
		const firstArmyId = await armyIdOf(first);
		const secondArmyId = await armyIdOf(second);
		await server.db.updateTable('api_archetypes').where('id', '=', second).set({ status: 'retired' }).execute();
		server.sitemap.invalidate();

		const xml = await server.sitemap.getSitemap();
		const paths = Array.from(xml.matchAll(/<loc>(.*?)<\/loc>/g)).map((match) => new URL(match[1]).pathname);
		for (const path of [
			'/meta/town-halls',
			'/meta/browse',
			'/meta/town-hall-18',
			'/meta/troops/archer',
			'/meta/heroes/dragon-duke',
			`/armies/${firstArmyId}`,
			`/armies/${userArmyId}`,
		]) {
			assert.include(paths, path);
		}
		assert.notInclude(paths, '/meta');
		assert.notInclude(paths, '/meta/town-hall-17');
		assert.notInclude(paths, '/meta/troops/goblin', 'no armies use it');
		assert.notInclude(paths, `/armies/${secondArmyId}`, 'retired');
		assert.lengthOf(
			paths.filter((path) => path === `/armies/${firstArmyId}`),
			1
		);

		// Nor on the listing
		const { armies } = await server.liveMeta.getListing(req, { townHall: 18 });
		assert.deepEqual(
			armies.map((army) => army.id),
			[firstArmyId]
		);
	});

	describe('Army stats', function () {
		it('should split out the battles against its own town hall from those against higher ones', async function () {
			// Against a higher town hall, none 3-starred
			await addBattles(first, 5, 0, ARMY, 19);
			try {
				await server.liveMeta.runListing(NOW);
				const stats = await server.liveMeta.getArmyStats(await armyIdOf(first), NOW);
				assert.include(stats, { battles: 28, threeStars: 23 });
				assert.deepEqual(stats!.sameTownHall, { battles: 23, threeStars: 23 });
				assert.strictEqual(stats!.townHallThreeStarRate, 48 / 68);

				// Its card too
				const { armies } = await server.liveMeta.getListing(req, { townHall: 18 });
				assert.strictEqual(armies[0].listingStats?.sameTownHallThreeStarRate, 1);
				assert.isNull(armies[1].listingStats?.sameTownHallThreeStarRate, 'every battle was against its own town hall');

				// Not with too few against its own town hall to say
				server.liveMeta.config = { ...server.liveMeta.config, minStatBattles: 24 };
				const { armies: fewer } = await server.liveMeta.getListing(req, { townHall: 18 });
				assert.isNull(fewer[0].listingStats?.sameTownHallThreeStarRate);
			} finally {
				server.liveMeta.config = { ...server.liveMeta.config, minStatBattles: DEFAULT_API_ARMY_CONFIG.minStatBattles };
				await server.db.deleteFrom('api_battles').where('archetypeId', '=', first).where('defenderTh', '=', 19).execute();
				await server.liveMeta.runListing(NOW);
			}
		});

		it('should give the stats of an API army', async function () {
			const stats = await server.liveMeta.getArmyStats(await armyIdOf(first), NOW);

			assert.isNotNull(stats);
			assert.include(stats, { townHall: 18, status: 'listed', rank: 1, battles: 23, threeStars: 23, players: 23, avgStars: 3 });
			assert.strictEqual(stats!.townHallThreeStarRate, 48 / 63);
			assert.strictEqual(stats!.usage, 23 / 63, "its share of the town hall's battles");
			assert.isFalse(stats!.legendLeague);
			assert.deepEqual(stats!.sameTownHall, { battles: 23, threeStars: 23 });

			const { index } = server.gameData;
			const choices = new Map(stats!.choices.map((choice) => [choice.key, choice]));
			assert.deepEqual([...choices.keys()].slice(0, 6), ['troops', 'spells', 'siege', 'clanCastle', 'clanCastleSpells', 'heroes']);
			assert.lengthOf(stats!.choices, 14);

			// The most used, as the smaller set (also every battle 3-starred) is under minStatBattles
			const spellSet = index.spells.byClashId(2)!.name;
			assert.deepEqual(choices.get('spells'), {
				key: 'spells',
				battles: 23,
				options: [
					{ key: spellSet, names: [spellSet], battles: 20, threeStars: 20, players: 20 },
					{ key: index.spells.byClashId(9)!.name, names: [index.spells.byClashId(9)!.name], battles: 3, threeStars: 3, players: 3 },
				],
				pick: spellSet,
				multiple: false,
			});

			// Every battle is the same army, so each hero has one option, used in all of them
			for (const hero of ['Barbarian King', 'Archer Queen', 'Grand Warden', 'Dragon Duke']) {
				for (const kind of ['equipment', 'pet']) {
					const choice = choices.get(`${kind}:${hero}`)!;
					assert.strictEqual(choice.battles, 23);
					assert.lengthOf(choice.options, 1);
					assert.strictEqual(choice.pick, choice.options[0].key);
				}
			}
			// Picked by name alone, wherever it's carried
			assert.isDefined(index.sieges.byName(choices.get('siege')!.pick!));
			for (const key of ['clanCastle', 'clanCastleSpells']) {
				assert.isNull(choices.get(key)!.pick);
				assert.isTrue(choices.get(key)!.multiple);
			}
		});

		it('should leave out choices under minStatBattles', async function () {
			const stats = await server.liveMeta.getArmyStats(await armyIdOf(second), NOW);
			// 20 battles, the minimum
			assert.lengthOf(stats!.choices, 14);

			server.liveMeta.config.minStatBattles = 21;
			await server.liveMeta.runListing(NOW);
			const fewer = await server.liveMeta.getArmyStats(await armyIdOf(second), NOW);
			server.liveMeta.config.minStatBattles = DEFAULT_API_ARMY_CONFIG.minStatBattles;
			await server.liveMeta.runListing(NOW);

			assert.deepEqual(fewer!.choices, []);
		});

		it("should compute listed armies' stats in the listing run", async function () {
			const armyId = await armyIdOf(first);
			const stats = await server.liveMeta.getArmyStats(armyId, NOW);
			assert.strictEqual(await server.liveMeta.getArmyStats(armyId, NOW), stats);

			// Not computed when viewed, so a new battle only shows after the next run
			await addBattles(first, 1, 1);
			const lateTag = `#PAGES${battleIndex}`;
			assert.strictEqual(await server.liveMeta.getArmyStats(armyId, NOW), stats);

			await server.liveMeta.runListing(NOW);
			const next = await server.liveMeta.getArmyStats(armyId, NOW);
			assert.strictEqual(next!.battles, stats!.battles + 1);

			await server.db.deleteFrom('api_battles').where('attackerTag', '=', lateTag).execute();
			await server.liveMeta.runListing(NOW);
		});

		it('should cache stats of armies that are not listed until the next listing run', async function () {
			const armyId = await armyIdOf(first);
			// As if a listing run retired it
			await server.db.updateTable('api_archetypes').where('armyId', '=', armyId).set({ status: 'retired' }).execute();
			server.liveMeta['listedArmyStats'].delete(armyId);
			try {
				// Views at the same time share one computation
				const [stats, again] = await Promise.all([server.liveMeta.getArmyStats(armyId, NOW), server.liveMeta.getArmyStats(armyId, NOW)]);
				assert.include(stats, { status: 'retired' });
				assert.strictEqual(again, stats);
				assert.strictEqual(await server.liveMeta.getArmyStats(armyId, NOW), stats);
			} finally {
				await server.db.updateTable('api_archetypes').where('armyId', '=', armyId).set({ status: 'listed' }).execute();
				await server.liveMeta.runListing(NOW);
			}
		});

		it('should give no stats for community armies', async function () {
			assert.isNull(await server.liveMeta.getArmyStats(userArmyId, NOW));
		});
	});
});

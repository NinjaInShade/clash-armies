import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, beforeAll, afterAll } from 'vitest';
import { UnitModel } from '#models/Unit.svelte.ts';
import { Server } from '#server/api/Server.ts';
import { DEFAULT_API_ARMY_CONFIG } from '#server/clash/archetypeScoring.ts';
import { db } from '#server/db.ts';
import { analyseShareCode } from '#shared/shareCode.ts';
import { HOUR } from '#shared/utils.ts';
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
				battleAt: new Date(+NOW - HOUR - i * 1000),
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

	it('should summarise the town halls with listings, what their armies use, and the battles this week', async function () {
		const { townHalls, used, battlesThisWeek } = server.liveMeta.summary;
		assert.deepEqual(townHalls, [18]);
		assert.strictEqual(battlesThisWeek, 63);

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
});

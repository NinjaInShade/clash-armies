import { describe, it, beforeAll, afterAll } from 'vitest';
import { rollingShare } from '#server/api/LiveMetaAPI.ts';
import { Server } from '#server/api/Server.ts';
import { SYSTEM_USER } from '#server/api/UserAPI.ts';
import { DEFAULT_API_ARMY_CONFIG, type LiveMetaConfig } from '#server/clash/archetypeScoring.ts';
import { db } from '#server/db.ts';
import { analyseShareCode, apiArmyName, parseShareCode, resolveShareCode } from '#shared/shareCode.ts';
import { DAY, HOUR, MINUTE } from '#shared/utils.ts';
import { assert, createReq, createUsers, USER } from '../testutil';

type ArchetypeState = {
	status: string;
	armyId: number | null;
	statusChangedAt: Date;
	firstListedAt: Date | null;
	lastRankedAt: Date | null;
};

// Real TH18 armies
const ARMY_A = 'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5';
const ARMY_B = 'h0p8e14_8-1p9e48_39-2p7e24_19-7p4e60_52i1x75-1x1-1x57-1x64-1x109d1x9-3x109u4x1-7x147-1x58-1x97-3x123-1x28-2x82s2x120-2x98-1x2-1x5-1x17-1x35';

// Army A with more Valkyries than a TH18 army camp holds (so it fails `validateArmy`)
const ARMY_A_OVER_CAPACITY = ARMY_A.replace('u3x12-', 'u20x12-');

// Army A, having left its Healers undeployed (e.g. a quick win)
const ARMY_A_FEW_TROOPS = ARMY_A.replace('u3x12-5x7-', 'u3x12-');

const SIGNATURE_PREFIX = 'test:listing:';

describe('Live meta listing', function () {
	let server: Server;

	/** The simulated time of each run */
	const T0 = new Date();

	let battleIndex = 0;

	async function createArchetype(name: string, townHall = 18) {
		const { insertId } = await server.db
			.insertInto('api_archetypes')
			.values({ signature: SIGNATURE_PREFIX + name, townHall })
			.executeTakeFirstOrThrow();
		return Number(insertId);
	}

	/**
	 * Adds battles an hour before `at`, the first `threeStars` of them 3-starred.
	 */
	async function addBattles(archetypeId: number, at: Date, battles: number, threeStars = battles, shareCode = ARMY_A, townHall = 18) {
		const rows = Array.from({ length: battles }, (_, i) => {
			battleIndex++;
			return {
				attackerTag: `#LIST${battleIndex}`,
				battleAt: new Date(+at - HOUR - i * 1000),
				defenderTag: '#DEFENDER',
				shareCode,
				troopHousing: analyseShareCode(shareCode, townHall, server.gameData).troopHousing,
				archetypeId,
				attackerTh: townHall,
				defenderTh: townHall,
				leagueTier: 36,
				battleType: 2,
				stars: i < threeStars ? 3 : 2,
				destruction: i < threeStars ? 100 : 80,
				durationSec: 120,
			};
		});
		await server.db.insertInto('api_battles').values(rows).execute();
	}

	/**
	 * A tracked player at `townHall` polled at `at`, so collection there looks like it's still going then (see the outage guard).
	 *
	 * Before the first, the town hall has no tracked players, so nothing looks like an outage.
	 */
	async function heartbeat(at: Date, townHall = 18) {
		battleIndex++;
		await server.db
			.insertInto('api_players')
			.values({ tag: `#BEAT${battleIndex}`, townHall, lastPolledAt: at })
			.execute();
	}

	async function state(archetypeId: number): Promise<ArchetypeState> {
		return server.db
			.selectFrom('api_archetypes')
			.where('id', '=', archetypeId)
			.select(['status', 'armyId', 'statusChangedAt', 'firstListedAt', 'lastRankedAt'])
			.executeTakeFirstOrThrow();
	}

	async function cleanUp() {
		// Other tests' battles would rank too
		await server.db.deleteFrom('api_archetype_scores').execute();
		await server.db.deleteFrom('api_battles').execute();
		await server.db.deleteFrom('api_archetypes').execute();
		await server.db.deleteFrom('army_units').execute();
		await server.db.deleteFrom('armies').execute();
		// Other tests' players would decide the outage guard
		await server.db.deleteFrom('api_players').execute();
	}

	function at(ms: number) {
		return new Date(+T0 + ms);
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		await createUsers(server);
		await cleanUp();
		server.liveMeta.config = {
			...DEFAULT_API_ARMY_CONFIG,
			proTierFloors: {},
			minNearFullTroopBattles: 1,
			minPlayers: 1,
			// Keeping armies ranked within 3 (see `keepRank`)
			maxListSize: 2,
			retireDays: 7,
		};
	});

	afterAll(async function () {
		await cleanUp();
		await server.dispose();
	});

	describe('Recommended army', function () {
		it('should pick the battle matching the most recommended choices', async function () {
			const id = await createArchetype('recommended');
			await addBattles(id, T0, 2, 2, ARMY_A);
			await addBattles(id, T0, 1, 1, ARMY_B);

			const scores = await server.liveMeta.scoreArchetypes(T0);
			const score = scores.get(18)!.find((s) => s.archetypeId === id)!;
			// Too few battles for any option to be common, so the most used are recommended (army A's)
			const recommended = await server.liveMeta.getRecommendedArmy(score, T0);

			assert.isNotNull(recommended);
			const expected = resolveShareCode(parseShareCode(ARMY_A), server.gameData, 18).army!;
			assert.deepEqual(
				recommended!.shareCode.units.map((u) => [u.info.name, u.amount]),
				expected.units.map((u) => [u.info.name, u.amount])
			);
			assert.strictEqual(recommended!.model.townHall, 18);
			assert.isAbove(recommended!.model.units.length, 0);

			await server.db.deleteFrom('api_battles').where('archetypeId', '=', id).execute();
			await server.db.deleteFrom('api_archetypes').where('id', '=', id).execute();
		});

		it('should fall back to the next battle when the best one is not a valid army, or give none if no battle is', async function () {
			const id = await createArchetype('invalid');
			// The invalid army is the most played, so the best match
			await addBattles(id, T0, 3, 3, ARMY_A_OVER_CAPACITY);

			const score = async () => (await server.liveMeta.scoreArchetypes(T0)).get(18)!.find((s) => s.archetypeId === id)!;
			assert.isNull(await server.liveMeta.getRecommendedArmy(await score(), T0));

			await addBattles(id, T0, 1, 1, ARMY_A);
			const recommended = await server.liveMeta.getRecommendedArmy(await score(), T0);
			assert.isNotNull(recommended);
			const valid = resolveShareCode(parseShareCode(ARMY_A), server.gameData, 18).army!;
			assert.deepEqual(
				recommended!.shareCode.units.map((u) => [u.info.name, u.amount]),
				valid.units.map((u) => [u.info.name, u.amount])
			);

			await server.db.deleteFrom('api_battles').where('archetypeId', '=', id).execute();
			await server.db.deleteFrom('api_archetypes').where('id', '=', id).execute();
		});
	});

	describe('Lifecycle', function () {
		let a: number;
		let b: number;
		let c: number;
		let d: number;
		let e: number;
		let f: number;

		beforeAll(async function () {
			[a, b, c, d, e, f] = await Promise.all(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => createArchetype(name)));
		});

		it('should list the top armies, creating their armies rows', async function () {
			// Ranks a, b (listed), c (kept), d
			await addBattles(a, T0, 10, 10);
			await addBattles(b, T0, 10, 9);
			await addBattles(c, T0, 10, 8);
			await addBattles(d, T0, 10, 7);

			const run = await server.liveMeta.runListing(T0);
			assert.sameMembers(run.listed, [a, b]);
			assert.sameMembers(run.created, [a, b]);
			assert.deepEqual(run.retired, []);

			const stateA = await state(a);
			assert.include(stateA, { status: 'listed' });
			assert.closeTo(+stateA.firstListedAt!, +T0, 1000);
			assert.strictEqual((await state(c)).status, 'candidate');
			assert.isNotNull((await state(c)).lastRankedAt, 'ranked within keepRank');
			assert.isNull((await state(d)).lastRankedAt);

			const army = await server.army.getArmy(createReq(USER, server), stateA.armyId!);
			assert.include(army, { source: 'api', townHall: 18, createdBy: server.systemUserId, username: SYSTEM_USER.username });
			const { troopCapacity } = server.gameData.index.townHalls.byLevel(18)!;
			assert.strictEqual(army!.name, apiArmyName(resolveShareCode(parseShareCode(ARMY_A), server.gameData, 18).army!.units, troopCapacity));
			assert.isAbove(army!.units.length, 0);
			assert.isAbove(army!.equipment.length, 0);
			assert.isAbove(army!.pets.length, 0);

			const scores = await server.db.selectFrom('api_archetype_scores').selectAll().orderBy('rank').execute();
			assert.deepEqual(
				scores.map((s) => [s.archetypeId, s.rank]),
				[
					[a, 1],
					[b, 2],
					[c, 3],
					[d, 4],
				]
			);
		});

		it('should keep listed armies that drop out of the list, and refresh troops daily', async function () {
			// e and f take the top 2, pushing a to 3 (within keepRank) and b to 4
			const t1 = at(DAY);
			await addBattles(e, t1, 30);
			await addBattles(f, t1, 30);

			const run = await server.liveMeta.runListing(t1);
			assert.sameMembers(run.listed, [e, f]);
			assert.deepEqual(run.retired, []);
			assert.sameMembers(run.refreshed, [a, b], 'listed the day before');
			assert.strictEqual((await state(a)).status, 'listed');
			assert.strictEqual((await state(b)).status, 'listed');

			// Already refreshed today
			const again = await server.liveMeta.runListing(at(DAY + HOUR));
			assert.deepEqual(again.refreshed, []);
		});

		it('should retire armies not ranked within keepRank for retireDays', async function () {
			const t2 = at(DAY * 8);
			await heartbeat(t2);

			const run = await server.liveMeta.runListing(t2);
			assert.deepEqual(run.retired, [b]);
			const stateB = await state(b);
			assert.strictEqual(stateB.status, 'retired');
			assert.isNotNull(stateB.armyId, 'keeps its armies row');
			assert.strictEqual((await state(a)).status, 'listed', 'still ranked within keepRank');
		});

		it('should relist a returning army with the same armies row', async function () {
			const before = await state(b);
			const t3 = at(DAY * 8 + HOUR);
			await addBattles(b, t3, 40);

			const run = await server.liveMeta.runListing(t3);
			assert.include(run.listed, b);
			assert.notInclude(run.created, b);

			const after = await state(b);
			assert.strictEqual(after.status, 'listed');
			assert.strictEqual(after.armyId, before.armyId);
			assert.strictEqual(after.firstListedAt?.getTime(), before.firstListedAt?.getTime());
			assert.isAbove(+after.statusChangedAt, +after.firstListedAt!);
		});

		it('should recreate a deleted armies row', async function () {
			const { armyId } = await state(b);
			await server.db.deleteFrom('armies').where('id', '=', armyId!).execute();
			assert.isNull((await state(b)).armyId);

			const t4 = at(DAY * 8 + HOUR * 2);
			await heartbeat(t4);
			const run = await server.liveMeta.runListing(t4);
			assert.deepEqual(run.created, [b]);
			assert.notInclude(run.listed, b, 'was already listed');

			const after = await state(b);
			assert.strictEqual(after.status, 'listed');
			assert.isNotNull(after.armyId);
			assert.notStrictEqual(after.armyId, armyId);
		});

		it('should not list or retire anything during a collection outage', async function () {
			// a is now ranked 4th (b, e, f ahead), so would retire 7 days after it last ranked within keepRank,
			// but no TH18 player has been polled for over a day (since t4)
			const t5 = at(DAY * 20);
			const run = await server.liveMeta.runListing(t5);
			assert.deepEqual(run.skippedTownHalls, [18]);
			assert.deepEqual(run.retired, []);
			assert.strictEqual((await state(a)).status, 'listed');

			// Once collection is back
			await heartbeat(t5);
			const resumed = await server.liveMeta.runListing(t5);
			assert.deepEqual(resumed.skippedTownHalls, []);
			assert.deepEqual(resumed.retired, [a]);
		});
	});

	describe('Unproven armies', function () {
		let config: LiveMetaConfig;

		beforeAll(async function () {
			await cleanUp();
			config = server.liveMeta.config;
		});

		afterAll(function () {
			server.liveMeta.config = config;
		});

		it('should retire armies with too few battles deploying nearly every troop straight away', async function () {
			const t0 = at(DAY * 30);
			const unproven = await createArchetype('unproven');
			const few = await createArchetype('few');
			// Mostly quick wins leaving out the Healers
			await addBattles(unproven, t0, 1, 1);
			await addBattles(unproven, t0, 5, 5, ARMY_A_FEW_TROOPS);
			await addBattles(few, t0, 2, 1);
			await heartbeat(t0);

			const run = await server.liveMeta.runListing(t0);
			assert.sameMembers(run.listed, [unproven, few]);

			// Unproven has the players to rank, but not enough battles deploying nearly every troop, while few just has too few players
			server.liveMeta.config = { ...config, minPlayers: 3, minNearFullTroopBattles: 2 };
			const t1 = at(DAY * 30 + HOUR);
			await heartbeat(t1);
			const next = await server.liveMeta.runListing(t1);
			assert.deepEqual(next.retired, [unproven]);
			assert.strictEqual((await state(unproven)).status, 'retired');
			assert.strictEqual((await state(few)).status, 'listed');
		});
	});

	describe('Boundaries', function () {
		beforeAll(async function () {
			await cleanUp();
		});

		it('should keep armies ranked exactly keepRank, and retire others retireDays after they last ranked within it', async function () {
			const t0 = at(DAY * 60);
			const [x, y, z] = await Promise.all(['x', 'y', 'z'].map((name) => createArchetype(name)));
			await addBattles(x, t0, 10, 10);
			await addBattles(y, t0, 10, 9);
			await addBattles(z, t0, 10, 8);
			await heartbeat(t0);
			assert.sameMembers((await server.liveMeta.runListing(t0)).listed, [x, y]);

			// p takes the top, so y drops to 3rd, exactly keepRank
			const p = await createArchetype('p');
			const t1 = at(DAY * 61);
			await addBattles(p, t1, 30, 30);
			await heartbeat(t1);
			await server.liveMeta.runListing(t1);

			// More than retireDays after y was listed, but it's still ranked within keepRank
			const t2 = at(DAY * 68);
			await heartbeat(t2);
			await server.liveMeta.runListing(t2);
			assert.strictEqual((await state(y)).status, 'listed');
			assert.closeTo(+(await state(y)).lastRankedAt!, +t2, 1000);

			// q pushes y to 4th, outside keepRank, so retireDays count from t2
			const q = await createArchetype('q');
			const t3 = at(DAY * 69);
			await addBattles(q, t3, 30, 30);
			await heartbeat(t3);
			await server.liveMeta.runListing(t3);

			const justBefore = new Date(+t2 + DAY * 7 - HOUR);
			await heartbeat(justBefore);
			assert.deepEqual((await server.liveMeta.runListing(justBefore)).retired, []);

			const justAfter = new Date(+t2 + DAY * 7 + HOUR);
			await heartbeat(justAfter);
			assert.deepEqual((await server.liveMeta.runListing(justAfter)).retired, [y]);
		});

		it('should only skip the town halls that look like a collection outage', async function () {
			await cleanUp();

			// A TH17 army of only Balloons, filling its army camp
			const { troopCapacity } = server.gameData.index.townHalls.byLevel(17)!;
			const balloon = server.gameData.units.find((unit) => unit.name === 'Balloon')!;
			const th17Army = `h0u${Math.floor(troopCapacity / balloon.housingSpace)}x${balloon.clashId}`;

			const t0 = at(DAY * 100);
			const th18 = await createArchetype('outage-th18');
			const th17 = await createArchetype('outage-th17', 17);
			await addBattles(th18, t0, 10);
			await addBattles(th17, t0, 10, 10, th17Army, 17);
			// TH18 players were last polled 2 days ago, TH17 players just now
			await heartbeat(new Date(+t0 - DAY * 2), 18);
			await heartbeat(t0, 17);

			const run = await server.liveMeta.runListing(t0);
			assert.deepEqual(run.skippedTownHalls, [18]);
			assert.deepEqual(run.listed, [th17]);
			assert.strictEqual((await state(th18)).status, 'candidate');
		});
	});

	describe('Usage over time', function () {
		it('should give a share over the days up to each day', function () {
			// Over 3 days each, so 2 shorter
			assert.deepEqual(rollingShare([1, 0, 2, 3, 0], [2, 0, 2, 6, 0], 3), [3 / 4, 5 / 8, 5 / 8]);
			// A day with few battles doesn't swing it
			assert.deepEqual(rollingShare([3, 30], [10, 60], 2), [33 / 70]);
			// Nothing to be a share of
			assert.deepEqual(rollingShare([0, 0, 1], [0, 0, 4], 2), [0, 1 / 4]);
			// Starting once there's enough to be a share of (4 over 2 days), then carrying on whatever follows
			assert.deepEqual(rollingShare([1, 1, 1, 0, 0], [1, 1, 3, 0, 0], 2, 4), [2 / 4, 1 / 3, 0]);
			assert.deepEqual(rollingShare([1, 1], [1, 1], 2, 4), []);
		});

		it("should be of every battle, not just those within a player's cap, and leave out the latest (incomplete) day", async function () {
			await cleanUp();

			const t0 = at(DAY * 130);
			const id = await createArchetype('daily');
			const other = await createArchetype('daily-other');
			const { maxBattlesPerPlayer } = server.liveMeta.config;

			// 3 days ago, one player with more battles than counted, and 500 battles of another army
			const battle = (archetypeId: number, attackerTag: string, i: number) => ({
				attackerTag,
				battleAt: new Date(+t0 - DAY * 3 - HOUR - i * MINUTE),
				defenderTag: '#DEFENDER',
				shareCode: ARMY_A,
				troopHousing: analyseShareCode(ARMY_A, 18, server.gameData).troopHousing,
				archetypeId,
				attackerTh: 18,
				defenderTh: 18,
				leagueTier: 36,
				battleType: 2,
				stars: 3,
				destruction: 100,
				durationSec: 120,
			});
			const rows = [
				...Array.from({ length: maxBattlesPerPlayer + 2 }, (_, i) => battle(id, '#DAILY', i)),
				...Array.from({ length: 500 }, (_, i) => battle(other, `#OTHER${i}`, i)),
			];
			await server.db.insertInto('api_battles').values(rows).execute();
			// Then a few battles by others within the last day
			await addBattles(id, t0, 4);
			await heartbeat(t0);

			await server.liveMeta.runListing(t0);
			const stats = await server.liveMeta.getArmyStats((await state(id)).armyId!, t0);

			assert.strictEqual(stats!.battles, maxBattlesPerPlayer + 4, 'the stats are over the counted battles');
			// The window ends a day ago, so 3 days ago is its third last day, which the days since are still over.
			// It starts there, as the town hall had too few battles before to give a share
			const share = (maxBattlesPerPlayer + 2) / (maxBattlesPerPlayer + 502);
			assert.deepEqual(stats!.dailyUsage, [share, share, share]);
		});
	});
});

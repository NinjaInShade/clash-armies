import { describe, it, beforeAll, afterAll } from 'vitest';
import { Server } from '#server/api/Server.ts';
import { DEFAULT_API_ARMY_CONFIG, scoreArchetypes, wilsonLowerBound, type LiveMetaConfig, type ArchetypeAggregateRow } from '#server/clash/archetypeScoring.ts';
import { db } from '#server/db.ts';
import { analyseShareCode } from '#shared/shareCode.ts';
import { DAY, MINUTE } from '#shared/utils.ts';
import { assert } from '../testutil';

/**
 * `playerRate` is the average player's 3-star rate, by default the same as over every battle.
 *
 * `nearFullTroopBattles` is by default every battle.
 */
type Battles = {
	battles: number;
	threeStars: number;
	players: number;
	playerRate?: number;
	destruction?: number;
	townHall?: number;
	nearFullTroopBattles?: number;
};

// A real, complete TH18 army
const FULL_ARMY = 'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5';

const CONFIG: LiveMetaConfig = { ...DEFAULT_API_ARMY_CONFIG, proTierFloors: { 18: 36 }, minPlayers: 10 };

function archetypeRow(
	archetypeId: number,
	{ battles, threeStars, players, playerRate = threeStars / battles, destruction = 90, townHall = 18, nearFullTroopBattles = battles }: Battles
): ArchetypeAggregateRow {
	return {
		archetypeId,
		townHall,
		battles,
		threeStars,
		sameThBattles: battles,
		sameThThreeStars: threeStars,
		destructionSum: destruction * battles,
		durationSum: 150 * battles,
		players,
		playerThreeStarRateSum: playerRate * players,
		nearFullTroopBattles,
	};
}

function ranks(scores: Map<number, { archetypeId: number; rank: number | null }[]>, townHall = 18) {
	return (scores.get(townHall) ?? []).map((a) => [a.archetypeId, a.rank]);
}

describe('Archetype scoring', function () {
	it('should compute the Wilson lower bound', function () {
		assert.closeTo(wilsonLowerBound(96, 120), 0.72, 0.005);
		assert.closeTo(wilsonLowerBound(131, 175), 0.68, 0.005);
		assert.closeTo(wilsonLowerBound(10, 10), 0.72, 0.005);
		assert.strictEqual(wilsonLowerBound(0, 0), 0);
	});

	it('should rank by the score of the 3-star rate, per town hall', function () {
		const rows = [
			archetypeRow(1, { battles: 175, threeStars: 131, players: 20 }),
			archetypeRow(2, { battles: 120, threeStars: 96, players: 20 }),
			archetypeRow(3, { battles: 50, threeStars: 45, players: 20, townHall: 17 }),
		];

		const scores = scoreArchetypes(rows, CONFIG);
		assert.deepEqual(ranks(scores), [
			[2, 1],
			[1, 2],
		]);
		assert.deepEqual(ranks(scores, 17), [[3, 1]]);

		const top = scores.get(18)![0];
		assert.closeTo(top.score, wilsonLowerBound(0.8 * 20, 20), 1e-9);
		assert.include(top, { battles: 120, threeStars: 96, players: 20, avgDestruction: 90, avgDurationSec: 150 });
	});

	it('should need enough players, however few battles each has', function () {
		const rows = [
			// Just enough players
			archetypeRow(1, { battles: 30, threeStars: 20, players: 10 }),
			// One battle each
			archetypeRow(2, { battles: 20, threeStars: 20, players: 20 }),
			// 9 players
			archetypeRow(3, { battles: 40, threeStars: 40, players: 9 }),
		];

		const scores = scoreArchetypes(rows, CONFIG);
		assert.deepEqual(ranks(scores), [
			[2, 1],
			[1, 2],
			[3, null],
		]);

		const ineligible = scores.get(18)!.find((a) => a.archetypeId === 3)!;
		assert.closeTo(ineligible.score, wilsonLowerBound(9, 9), 1e-9);
	});

	it('should need enough battles deploying nearly every troop', function () {
		const rows = [
			// Just enough
			archetypeRow(1, { battles: 40, threeStars: 20, players: 20, nearFullTroopBattles: 20 }),
			// Quick wins leaving a core troop undeployed (i.e. outcome-selected), which would otherwise rank first
			archetypeRow(2, { battles: 40, threeStars: 35, players: 32, nearFullTroopBattles: 19 }),
		];
		const scores = scoreArchetypes(rows, CONFIG);
		assert.deepEqual(ranks(scores), [
			[1, 1],
			[2, null],
		]);
	});

	it('should score over players, not battles', function () {
		const rows = [
			// A higher rate, but from only a few players
			archetypeRow(1, { battles: 60, threeStars: 45, players: 12 }),
			// A lower rate, from many players
			archetypeRow(2, { battles: 300, threeStars: 180, players: 150 }),
		];
		assert.deepEqual(ranks(scoreArchetypes(rows, CONFIG)), [
			[2, 1],
			[1, 2],
		]);

		// The same battles as 2, but its players' rates are lower on average (its best players play it the most)
		const lowerPlayerRate = archetypeRow(3, { battles: 300, threeStars: 180, players: 150, playerRate: 0.5 });
		assert.deepEqual(ranks(scoreArchetypes([rows[1], lowerPlayerRate], CONFIG)), [
			[2, 1],
			[3, 2],
		]);
	});

	it('should break ties by average destruction', function () {
		const rows = [
			archetypeRow(1, { battles: 40, threeStars: 30, players: 10, destruction: 90 }),
			archetypeRow(2, { battles: 40, threeStars: 30, players: 10, destruction: 95 }),
			archetypeRow(3, { battles: 40, threeStars: 30, players: 10, destruction: 90 }),
		];
		assert.deepEqual(ranks(scoreArchetypes(rows, CONFIG)), [
			[2, 1],
			[1, 2],
			[3, 3],
		]);
	});
});

describe('Archetype aggregates', function () {
	let server: Server;

	const TAG_PREFIX = '#SCORE';
	const SIGNATURE_PREFIX = 'test:scoring:';
	const NOW = new Date();

	let th18Id: number;
	let th17Id: number;
	let excludedId: number;
	let cappedId: number;
	let cappedAfterFiltersId: number;
	let battleIndex = 0;

	type BattleOptions = {
		attacker: string;
		attackerTh?: number;
		defenderTh?: number;
		leagueTier?: number | null;
		stars?: number;
		destruction?: number;
		daysAgo?: number;
		shareCode?: string;
	};

	async function createArchetype(name: string, townHall: number) {
		const { insertId } = await server.db
			.insertInto('api_archetypes')
			.values({ signature: SIGNATURE_PREFIX + name, townHall })
			.executeTakeFirstOrThrow();
		return Number(insertId);
	}

	async function insertBattle(archetypeId: number, options: BattleOptions) {
		const { attacker, attackerTh = 18, defenderTh = attackerTh, leagueTier = 36, stars = 3, destruction = 100, daysAgo = 1, shareCode = 'h0u5x7' } = options;

		// Unique per attacker, as the primary key needs
		battleIndex++;

		await server.db
			.insertInto('api_battles')
			.values({
				attackerTag: TAG_PREFIX + attacker,
				battleAt: new Date(+NOW - daysAgo * DAY - battleIndex * MINUTE),
				defenderTag: '#DEFENDER',
				shareCode,
				troopHousing: analyseShareCode(shareCode, attackerTh, server.gameData).troopHousing,
				archetypeId,
				attackerTh,
				defenderTh,
				leagueTier,
				battleType: leagueTier === 36 ? 2 : 1,
				stars,
				destruction,
				durationSec: 100,
			})
			.execute();
	}

	async function aggregates() {
		const rows = await server.liveMeta.getArchetypeAggregates(CONFIG, NOW);
		const ids = [th18Id, th17Id, excludedId, cappedId, cappedAfterFiltersId];
		return rows.filter((row) => ids.includes(row.archetypeId)).toSorted((a, b) => a.archetypeId - b.archetypeId);
	}

	async function cleanUp() {
		await server.db.deleteFrom('api_battles').where('attackerTag', 'like', `${TAG_PREFIX}%`).execute();
		await server.db.deleteFrom('api_archetypes').where('signature', 'like', `${SIGNATURE_PREFIX}%`).execute();
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		await cleanUp();

		th18Id = await createArchetype('th18', 18);
		th17Id = await createArchetype('th17', 17);
		excludedId = await createArchetype('excluded', 18);
		cappedId = await createArchetype('capped', 18);
		cappedAfterFiltersId = await createArchetype('capped-after-filters', 18);

		// One player with three battles (one deploying every troop), and another with one
		await insertBattle(th18Id, { attacker: 'A', stars: 3, destruction: 100, shareCode: FULL_ARMY });
		await insertBattle(th18Id, { attacker: 'A', stars: 2, destruction: 80 });
		await insertBattle(th18Id, { attacker: 'A', stars: 3, destruction: 100 });
		await insertBattle(th18Id, { attacker: 'B', stars: 1, destruction: 60 });

		// Not "pro" battles - hitting down, below the floor, no known tier, and outside the window
		for (const battle of [{ defenderTh: 17 }, { leagueTier: 35 }, { leagueTier: null }, { daysAgo: CONFIG.windowDays + 1 }]) {
			await insertBattle(th18Id, { attacker: 'C', ...battle });
			await insertBattle(excludedId, { attacker: 'C', ...battle });
		}

		// One player with 2 more battles than counted, the 2 oldest (inserted last) being their only 3 stars, and another player
		for (let i = 0; i < CONFIG.maxBattlesPerPlayer + 2; i++) {
			await insertBattle(cappedId, { attacker: 'E', stars: i < CONFIG.maxBattlesPerPlayer ? 2 : 3 });
		}
		await insertBattle(cappedId, { attacker: 'F', stars: 3 });

		// One player whose 3 newest battles hit down, then as many as counted, the oldest being their only 3 star
		for (let i = 0; i < 3; i++) {
			await insertBattle(cappedAfterFiltersId, { attacker: 'G', defenderTh: 17, stars: 3 });
		}
		for (let i = 0; i < CONFIG.maxBattlesPerPlayer; i++) {
			await insertBattle(cappedAfterFiltersId, { attacker: 'G', stars: i < CONFIG.maxBattlesPerPlayer - 1 ? 2 : 3 });
		}

		// No floor at TH17, so a ranked battle with no known tier counts
		await insertBattle(th17Id, { attacker: 'D', attackerTh: 17, leagueTier: null });
		await insertBattle(th17Id, { attacker: 'D', attackerTh: 17, leagueTier: 20 });
	});

	afterAll(async function () {
		await cleanUp();
		await server.dispose();
	});

	it('should give totals per archetype, counting distinct players', async function () {
		const rows = await aggregates();
		const th18 = rows.filter((row) => row.archetypeId === th18Id);
		assert.lengthOf(th18, 1);
		const { playerThreeStarRateSum, ...totals } = th18[0];
		assert.deepEqual(totals, {
			archetypeId: th18Id,
			townHall: 18,
			battles: 4,
			threeStars: 2,
			sameThBattles: 4,
			sameThThreeStars: 2,
			destructionSum: 340,
			durationSum: 400,
			players: 2,
			nearFullTroopBattles: 1,
		});
		// A 3-starred 2 of 3, B 0 of 1
		assert.closeTo(playerThreeStarRateSum, 2 / 3, 1e-9);
	});

	it("should only count each player's most recent battles, up to maxBattlesPerPlayer", async function () {
		const rows = await aggregates();
		const capped = rows.find((row) => row.archetypeId === cappedId);
		assert.include(capped, { battles: CONFIG.maxBattlesPerPlayer + 1, threeStars: 1, players: 2 });
	});

	it("should only cap a player's battles that count, so ones left out don't take their place", async function () {
		const rows = await aggregates();
		const capped = rows.find((row) => row.archetypeId === cappedAfterFiltersId);
		assert.include(capped, { battles: CONFIG.maxBattlesPerPlayer, threeStars: 1, players: 1 });
	});

	it('should leave out hitting down, below the floor and outside the window', async function () {
		const rows = await aggregates();
		assert.isFalse(
			rows.some((row) => row.archetypeId === excludedId),
			'an archetype with only excluded battles has no rows'
		);
	});

	it('should allow battles without a tier at town halls without a floor', async function () {
		const rows = await aggregates();
		const total = rows.find((row) => row.archetypeId === th17Id);
		assert.strictEqual(total?.battles, 2);
		assert.strictEqual(total?.townHall, 17);
	});

	it('should count the battles against its own town hall apart from those against higher ones', async function () {
		// Against a higher town hall, the only one not 3-starred
		await insertBattle(th17Id, { attacker: 'H', attackerTh: 17, defenderTh: 18, leagueTier: 20, stars: 2 });
		try {
			const rows = await aggregates();
			const total = rows.find((row) => row.archetypeId === th17Id);
			assert.include(total, { battles: 3, threeStars: 2, sameThBattles: 2, sameThThreeStars: 2 });
		} finally {
			await server.db.deleteFrom('api_battles').where('archetypeId', '=', th17Id).where('defenderTh', '=', 18).execute();
		}
	});

	it('should score the aggregates', async function () {
		const rows = await aggregates();
		const scores = scoreArchetypes(rows, { ...CONFIG, minNearFullTroopBattles: 0, minPlayers: 1 });
		const th18 = scores.get(18)!.find((a) => a.archetypeId === th18Id)!;
		assert.strictEqual(th18.players, 2);
		// Below the capped archetype, whose players average 50% (F 1 of 1, E 0 of 10), to this one's 33%
		assert.strictEqual(th18.rank, 2);
		// Over its players
		assert.closeTo(th18.score, wilsonLowerBound(2 / 3, 2), 1e-9);
	});
});

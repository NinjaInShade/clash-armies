import { describe, it, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import { Server } from '#server/api/Server.ts';
import { BattleCollector, type BattleCollectorConfig } from '#server/clash/BattleCollector.ts';
import { LEGEND_I_TIER, toBattles } from '#server/clash/battles.ts';
import type { BattleLogEntry } from '#server/clash/ClashAPI.ts';
import { db } from '#server/db.ts';
import { DAY, HOUR, MINUTE, SECOND } from '#shared/utils.ts';
import { assert, byRoute, mockFetch, mockResponse } from '../testutil';

/** Raw API responses, by path, with tags not URL encoded (e.g. `/players/#P1/battlelog`) */
type Routes = Record<string, unknown>;

/** TH18 army */
const ARMY_A = 'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5';
/** TH18 army */
const ARMY_B = 'h0p8e14_8-1p9e48_39-2p7e24_19-7p4e60_52i1x75-1x1-1x57-1x64-1x109d1x9-3x109u4x1-7x147-1x58-1x97-3x123-1x28-2x82s2x120-2x98-1x2-1x5-1x17-1x35';

/** An army with a troop the game data doesn't know (e.g. after a game update) */
const ARMY_UNKNOWN = 'h0u10x9999s1x9';

/** When the current mock league week started */
const LEAGUE_SEASON_ID = Math.floor((Date.now() - DAY * 2) / 1000);

/**
 * Stubs `fetch` to answer API requests from `routes` (a 404 for anything else), recording each request made.
 *
 * A route's value is the response body (status 200), or a response made with {@link mockResponse}.
 */
function mockAPI(routes: Routes) {
	const byRouteFn = byRoute(routes, clashPath);
	return mockFetch(byRouteFn);
}

/** The path of an API request URL, as used by {@link Routes} */
function clashPath(url: string) {
	const { pathname, search } = new URL(url);
	return decodeURIComponent(pathname + search).replace(/^\/v1/, '');
}

/** A raw player profile */
function rawPlayer(tag: string, townHall: number, tier: number, leagueGroupTag = '#0', extra: { trophies?: number; clanTag?: string } = {}) {
	return {
		tag,
		name: 'Player',
		townHallLevel: townHall,
		trophies: extra.trophies ?? 5000,
		...(extra.clanTag ? { clan: { tag: extra.clanTag, name: 'Clan' } } : {}),
		leagueTier: { id: 105_000_000 + tier, name: `Tier ${tier}` },
		currentLeagueGroupTag: leagueGroupTag,
		currentLeagueSeasonId: LEAGUE_SEASON_ID,
	};
}

/** A raw clan member */
function rawClanMember(tag: string, townHall: number, tier: number, trophies = 5000) {
	return { tag, name: 'Player', townHallLevel: townHall, leagueTier: { id: 105_000_000 + tier, name: `Tier ${tier}` }, trophies };
}

/** A raw battle log entry */
function rawBattle(overrides: { attack: boolean; opponent: string; battleAt: Date; battleType?: string; army?: string | null; opponentTownHall?: number }) {
	return {
		battleType: overrides.battleType ?? 'legend',
		attack: overrides.attack,
		armyShareCode: overrides.army === undefined ? ARMY_A : overrides.army,
		opponentPlayerTag: overrides.opponent,
		opponentName: 'Opponent',
		// Reported one lower than the real town hall
		opponentTownHallLevel: (overrides.opponentTownHall ?? 18) - 1,
		stars: 3,
		destructionPercentage: 100,
		battleTime: 150,
		battleTimestamp: overrides.battleAt.toISOString().replaceAll(/[-:]/g, ''),
	};
}

function rawRankings(players: { tag: string; tier: number; trophies?: number }[]) {
	return {
		items: players.map((player, i) => ({
			tag: player.tag,
			name: 'Player',
			rank: i + 1,
			trophies: player.trophies ?? 5000,
			leagueTier: { id: 105_000_000 + player.tier, name: `Tier ${player.tier}` },
		})),
	};
}

/** `ms` ago, rounded down to the second */
function msAgo(ms: number) {
	const ago = Math.floor((Date.now() - ms) / 1000) * 1000;
	return new Date(ago);
}

describe('Battle collector', function () {
	let server: Server;

	async function trackPlayer(
		tag: string,
		values: {
			townHall?: number;
			leagueTier?: number;
			leagueWeekStart?: Date;
			trophies?: number;
			lastPolledAt?: Date;
			profileFetchedAt?: Date;
			addedTime?: Date;
		} = {}
	) {
		await server.db
			.insertInto('api_players')
			.values({ tag, ...values })
			.execute();
	}

	async function getPlayer(tag: string) {
		return server.db.selectFrom('api_players').where('tag', '=', tag).selectAll().executeTakeFirst();
	}

	async function getTrackedTags() {
		const rows = await server.db.selectFrom('api_players').select('tag').orderBy('tag').execute();
		return rows.map((row) => row.tag);
	}

	async function getBattles() {
		return server.db.selectFrom('api_battles').selectAll().orderBy('battleAt').execute();
	}

	async function insertBattle(
		attackerTag: string,
		battleAt: Date,
		values: { defenderTag?: string; shareCode?: string; attackerTh?: number; archetypeId?: number | null } = {}
	) {
		await server.db
			.insertInto('api_battles')
			.values({
				attackerTag,
				battleAt,
				defenderTag: '#DEFENDER',
				shareCode: ARMY_A,
				attackerTh: 18,
				defenderTh: 18,
				battleType: 2,
				stars: 3,
				destruction: 100,
				durationSec: 150,
				...values,
			})
			.execute();
	}

	beforeAll(async function () {
		server = new Server(db, {
			clash: { token: 'test-token', limits: { maxPerSecond: 1000 }, retries: { baseDelay: 1 } },
			battleCollector: { enabled: false, config: { playerDelay: 0 } },
		});
		await server.init();
	});

	beforeEach(async function () {
		await server.db.deleteFrom('api_players').execute();
		await server.db.deleteFrom('api_battles').execute();
		await server.db.deleteFrom('api_archetypes').execute();
	});

	afterEach(function () {
		vi.unstubAllGlobals();
		server.clashAPI.resume();
	});

	afterAll(async function () {
		await server.db.deleteFrom('api_players').execute();
		await server.db.deleteFrom('api_battles').execute();
		await server.db.deleteFrom('api_archetypes').execute();
		await server.dispose();
	});

	describe('Converting battle logs', function () {
		const owner = { tag: '#OWNER', townHall: 17, townHallChangedAt: null, leagueTier: 33, leagueWeekStart: msAgo(DAY * 2), trophies: 4800 };

		function entry(overrides: Partial<BattleLogEntry>): BattleLogEntry {
			return {
				battleType: 'ranked',
				attack: true,
				opponentTag: '#OPPONENT',
				opponentTownHall: 18,
				armyShareCode: ARMY_A,
				stars: 2,
				destructionPercentage: 87.6,
				durationSeconds: 170,
				battleAt: msAgo(HOUR),
				...overrides,
			};
		}

		it('should give attacks the player as attacker, with their town hall, tier and trophies', function () {
			const { battles } = toBattles(owner, [entry({ attack: true })], server.gameData);

			assert.lengthOf(battles, 1);
			assert.containSubset(battles[0], {
				attackerTag: '#OWNER',
				attackerTh: 17,
				defenderTag: '#OPPONENT',
				defenderTh: 18,
				leagueTier: 33,
				attackerTrophies: 4800,
				battleType: 1,
				stars: 2,
				destruction: 88,
				durationSec: 170,
				shareCode: ARMY_A,
				troopHousing: 352,
			});
			assert.match(battles[0].signature!, /^v1:th17:/);
		});

		it("should give defenses the opponent as attacker, with the player's tier when ranked (as they're in the same league group)", function () {
			const { battles } = toBattles(owner, [entry({ attack: false })], server.gameData);

			assert.containSubset(battles[0], { attackerTag: '#OPPONENT', attackerTh: 18, defenderTag: '#OWNER', defenderTh: 17, leagueTier: 33 });
			// Not in the log, see `storeBattles`
			assert.isNull(battles[0].attackerTrophies);
			assert.match(battles[0].signature!, /^v1:th18:/);
		});

		it("should give ranked battles outside the player's league week an unknown tier", function () {
			const entries = [entry({ battleAt: msAgo(DAY * 3) }), entry({ battleAt: msAgo(DAY) }), entry({ attack: false, battleAt: msAgo(DAY * 3) })];
			const { battles } = toBattles(owner, entries, server.gameData);

			assert.deepEqual(
				battles.map((battle) => battle.leagueTier),
				[null, 33, null]
			);

			// The week is over, so their tier may have changed since
			const lastWeek = { ...owner, leagueWeekStart: msAgo(DAY * 8) };
			assert.isNull(toBattles(lastWeek, [entry({ battleAt: msAgo(HOUR) })], server.gameData).battles[0].leagueTier);
		});

		it("should give ranked battles in the player's previous league week their previous tier", function () {
			const previousLeague = { tier: 30, weekStart: msAgo(DAY * 9) };
			const entries = [
				entry({ battleAt: msAgo(DAY * 3) }),
				entry({ attack: false, battleAt: msAgo(DAY * 3) }),
				entry({ battleAt: msAgo(HOUR) }),
				entry({ battleAt: msAgo(DAY * 10) }),
			];
			const { battles } = toBattles({ ...owner, previousLeague }, entries, server.gameData);

			assert.deepEqual(
				battles.map((battle) => battle.leagueTier),
				[30, 30, 33, null]
			);
		});

		it('should give ranked battles an unknown tier when the league week is unknown, or the player is in Legend I', function () {
			const unknownWeek = { ...owner, leagueWeekStart: null };
			assert.isNull(toBattles(unknownWeek, [entry({})], server.gameData).battles[0].leagueTier);

			// Before reaching Legend I
			const legend = { ...owner, leagueTier: LEGEND_I_TIER };
			assert.isNull(toBattles(legend, [entry({})], server.gameData).battles[0].leagueTier);
		});

		it('should give legend battles the Legend I tier, attacks and defenses', function () {
			const { battles } = toBattles(owner, [entry({ battleType: 'legend', attack: true }), entry({ battleType: 'legend', attack: false })], server.gameData);

			assert.deepEqual(
				battles.map((battle) => [battle.battleType, battle.leagueTier]),
				[
					[2, LEGEND_I_TIER],
					[2, LEGEND_I_TIER],
				]
			);
		});

		it('should skip other battle types, and battles without an army or opponent', function () {
			const entries = [
				entry({ battleType: 'homeVillage' }),
				entry({ battleType: 'other' }),
				entry({ armyShareCode: null }),
				// No opponent, e.g. a match that was never played
				entry({ opponentTag: null, opponentTownHall: null }),
			];
			const { battles } = toBattles(owner, entries, server.gameData);
			assert.lengthOf(battles, 0);
		});

		it('should skip battles from before the player last changed town hall', function () {
			const upgraded = { ...owner, townHallChangedAt: msAgo(HOUR * 2) };
			const entries = [entry({ battleAt: msAgo(HOUR * 3) }), entry({ attack: false, battleAt: msAgo(HOUR * 3) }), entry({ battleAt: msAgo(HOUR) })];
			const { battles } = toBattles(upgraded, entries, server.gameData);
			assert.lengthOf(battles, 1);
			assert.deepEqual(battles[0].battleAt, msAgo(HOUR));
		});

		it('should keep battles with unknown IDs without a signature, reporting the IDs', function () {
			const { battles, unknown } = toBattles(owner, [entry({ armyShareCode: ARMY_UNKNOWN })], server.gameData);
			assert.lengthOf(battles, 1);
			assert.isNull(battles[0].signature);
			assert.isNull(battles[0].troopHousing);
			assert.deepEqual(unknown, [{ type: 'troop', clashId: 9999 }]);
		});
	});

	describe('Polling', function () {
		it('should fetch a new player profile and store their battles and archetypes', async function () {
			await trackPlayer('#P1');

			const attackAt = msAgo(HOUR * 2);
			const defenseAt = msAgo(HOUR);

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 35, '#GROUP', { trophies: 4900 }),
				'/players/#P1/battlelog': {
					items: [
						rawBattle({ attack: true, opponent: '#OPP1', battleAt: attackAt, battleType: 'ranked', army: ARMY_A }),
						rawBattle({ attack: false, opponent: '#OPP2', battleAt: defenseAt, battleType: 'ranked', army: ARMY_B }),
						rawBattle({ attack: true, opponent: '#OPP3', battleAt: msAgo(HOUR * 3), battleType: 'homeVillage' }),
					],
				},
			});

			assert.equal(await server.battleCollector.pollDuePlayers(), 1);

			const player = await getPlayer('#P1');
			assert.containSubset(player, { townHall: 18, leagueTier: 35, leagueWeekStart: new Date(LEAGUE_SEASON_ID * 1000) });
			assert.instanceOf(player?.profileFetchedAt, Date);
			assert.instanceOf(player?.lastPolledAt, Date);

			const battles = await getBattles();
			assert.lengthOf(battles, 2);
			assert.containSubset(battles[0], { attackerTag: '#P1', battleAt: attackAt, leagueTier: 35, attackerTh: 18, attackerTrophies: 4900 });
			assert.containSubset(battles[1], { attackerTag: '#OPP2', battleAt: defenseAt, leagueTier: 35, defenderTh: 18, attackerTrophies: null });

			const archetypes = await server.db.selectFrom('api_archetypes').selectAll().execute();
			assert.lengthOf(archetypes, 2);
			for (const battle of battles) {
				const archetype = archetypes.find((archetype) => archetype.id === battle.archetypeId);
				assert.containSubset(archetype, { status: 'candidate', townHall: 18 });
			}

			// Polled, so no longer due
			assert.equal(await server.battleCollector.pollDuePlayers(), 0);
		});

		it('should store a battle between two tracked players once', async function () {
			const battleAt = msAgo(HOUR);

			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });
			await trackPlayer('#P2', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			mockAPI({
				'/players/#P1/battlelog': { items: [rawBattle({ attack: true, opponent: '#P2', battleAt })] },
				// The defender's side is timed around the start of the battle, the attacker's around the end
				'/players/#P2/battlelog': { items: [rawBattle({ attack: false, opponent: '#P1', battleAt: new Date(+battleAt - SECOND * 165) })] },
			});

			await server.battleCollector.pollDuePlayers();

			const battles = await getBattles();
			assert.lengthOf(battles, 1);
			assert.containSubset(battles[0], { attackerTag: '#P1', defenderTag: '#P2', battleAt });
			// Both sides share one archetype
			assert.lengthOf(await server.db.selectFrom('api_archetypes').selectAll().execute(), 1);
		});

		it('should recognise the other side of a battle within 10 minutes, even in a later poll, but not battles further apart', async function () {
			const battleAt = msAgo(HOUR);
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() };

			await trackPlayer('#P1', profiled);
			await trackPlayer('#P2', profiled);

			mockAPI({
				'/players/#P1/battlelog': { items: [rawBattle({ attack: true, opponent: '#P2', battleAt })] },
				'/players/#P2/battlelog': { items: [] },
			});
			await server.battleCollector.pollDuePlayers();

			// The defender's side, polled later - the same battle just within the window, and an earlier one between them just outside it
			await server.db.updateTable('api_players').where('tag', '=', '#P2').set({ lastPolledAt: null }).execute();
			mockAPI({
				'/players/#P2/battlelog': {
					items: [
						rawBattle({ attack: false, opponent: '#P1', battleAt: new Date(+battleAt - MINUTE * 10 + SECOND) }),
						rawBattle({ attack: false, opponent: '#P1', battleAt: new Date(+battleAt - MINUTE * 11) }),
					],
				},
			});
			await server.battleCollector.pollDuePlayers();

			assert.deepEqual(
				(await getBattles()).map((battle) => +battle.battleAt),
				[+battleAt - MINUTE * 11, +battleAt]
			);
		});

		it("should give a tracked attacker's trophies to battles seen from the defender's side", async function () {
			const battleAt = msAgo(HOUR);

			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, trophies: 5100, profileFetchedAt: new Date() });
			await trackPlayer('#P2', { townHall: 18, leagueTier: 36, trophies: 5200, profileFetchedAt: new Date() });

			mockAPI({
				'/players/#P1/battlelog': { items: [] },
				'/players/#P2/battlelog': {
					items: [rawBattle({ attack: false, opponent: '#P1', battleAt }), rawBattle({ attack: false, opponent: '#UNTRACKED', battleAt: msAgo(HOUR * 2) })],
				},
			});

			await server.battleCollector.pollDuePlayers();

			const battles = await getBattles();
			assert.deepEqual(
				battles.map((battle) => [battle.attackerTag, battle.attackerTrophies]),
				[
					['#UNTRACKED', null],
					['#P1', 5100],
				]
			);
		});

		it('should store battles close together when they are against different defenders', async function () {
			const battleAt = msAgo(HOUR);

			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			mockAPI({
				'/players/#P1/battlelog': {
					items: [
						rawBattle({ attack: true, opponent: '#OPP1', battleAt }),
						rawBattle({ attack: true, opponent: '#OPP2', battleAt: new Date(+battleAt + SECOND * 5) }),
					],
				},
			});

			await server.battleCollector.pollDuePlayers();

			assert.lengthOf(await getBattles(), 2);
		});

		it('should not store a battle again when it is polled again', async function () {
			const battleAt = msAgo(HOUR);

			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });
			await insertBattle('#OPP1', new Date(+battleAt - SECOND * 165), { defenderTag: '#P1' });

			mockAPI({
				'/players/#P1/battlelog': {
					items: [
						// Already seen from the attacker's side
						rawBattle({ attack: false, opponent: '#OPP1', battleAt }),
						rawBattle({ attack: true, opponent: '#OPP2', battleAt }),
					],
				},
			});

			await server.battleCollector.pollDuePlayers();

			const battles = await getBattles();
			assert.deepEqual(
				battles.map((battle) => [battle.attackerTag, battle.defenderTag]),
				[
					['#OPP1', '#P1'],
					['#P1', '#OPP2'],
				]
			);
		});

		it('should only poll players who are due, never polled first', async function () {
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() };

			await trackPlayer('#RECENT', { ...profiled, lastPolledAt: msAgo(HOUR) });
			await trackPlayer('#ACTIVE', { ...profiled, lastPolledAt: msAgo(HOUR * 7) });
			await trackPlayer('#IDLE', { ...profiled, lastPolledAt: msAgo(HOUR * 7) });
			await trackPlayer('#STALE', { ...profiled, lastPolledAt: msAgo(HOUR * 25) });
			await trackPlayer('#NEW', profiled);

			await insertBattle('#ACTIVE', msAgo(HOUR * 12));
			// A defense doesn't make them active
			await insertBattle('#OTHER', msAgo(HOUR * 12));

			const calls = mockAPI({});
			await server.battleCollector.pollDuePlayers();

			// Profiles are a day old at most, so only battle logs are fetched
			assert.deepEqual(
				calls.map((call) => clashPath(call.url)),
				['/players/#NEW/battlelog', '/players/#STALE/battlelog', '/players/#ACTIVE/battlelog']
			);
		});

		it('should refresh profiles a day old', async function () {
			await trackPlayer('#P1', { townHall: 17, leagueTier: 30, profileFetchedAt: msAgo(DAY + HOUR) });

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 31),
				'/players/#P1/battlelog': { items: [] },
			});

			await server.battleCollector.pollDuePlayers();

			assert.containSubset(await getPlayer('#P1'), { townHall: 18, leagueTier: 31 });
		});

		it('should only store battles from after an upgrade is seen, as earlier ones may be at either town hall', async function () {
			await trackPlayer('#P1', { townHall: 17, leagueTier: 30, profileFetchedAt: msAgo(DAY + HOUR) });

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 30),
				'/players/#P1/battlelog': { items: [rawBattle({ attack: true, opponent: '#OPP', battleAt: msAgo(HOUR) })] },
			});

			await server.battleCollector.pollDuePlayers();

			const player = await getPlayer('#P1');
			assert.containSubset(player, { townHall: 18 });
			assert.instanceOf(player?.townHallChangedAt, Date);
			assert.lengthOf(await getBattles(), 0);
		});

		it('should refresh profiles once their league week is over', async function () {
			await trackPlayer('#P1', { townHall: 18, leagueTier: 30, leagueWeekStart: msAgo(DAY * 7 + HOUR), profileFetchedAt: msAgo(HOUR) });

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 31, '#GROUP'),
				'/players/#P1/battlelog': { items: [] },
			});

			await server.battleCollector.pollDuePlayers();

			assert.containSubset(await getPlayer('#P1'), { leagueTier: 31, leagueWeekStart: new Date(LEAGUE_SEASON_ID * 1000) });
		});

		it("should give battles from the end of the week that just ended the player's tier in it", async function () {
			const weekStart = new Date(LEAGUE_SEASON_ID * 1000);
			await trackPlayer('#P1', { townHall: 18, leagueTier: 30, leagueWeekStart: new Date(+weekStart - DAY * 7), profileFetchedAt: msAgo(HOUR) });

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 31, '#GROUP'),
				'/players/#P1/battlelog': {
					items: [
						rawBattle({ battleType: 'ranked', attack: true, opponent: '#OPP1', battleAt: new Date(+weekStart - HOUR) }),
						rawBattle({ battleType: 'ranked', attack: true, opponent: '#OPP2', battleAt: msAgo(HOUR) }),
					],
				},
			});

			await server.battleCollector.pollDuePlayers();

			assert.deepEqual(
				(await getBattles()).map((battle) => battle.leagueTier),
				[30, 31]
			);
		});

		it('should still know the tier of the week that just ended when reading the battle log fails after refreshing the profile', async function () {
			const weekStart = new Date(LEAGUE_SEASON_ID * 1000);
			const lastWeek = new Date(+weekStart - DAY * 7);
			await trackPlayer('#P1', { townHall: 18, leagueTier: 30, leagueWeekStart: lastWeek, profileFetchedAt: msAgo(HOUR) });

			const profile = rawPlayer('#P1', 18, 31, '#GROUP');
			const battleLog = {
				items: [
					rawBattle({ battleType: 'ranked', attack: true, opponent: '#OPP1', battleAt: new Date(+weekStart - HOUR) }),
					rawBattle({ battleType: 'ranked', attack: true, opponent: '#OPP2', battleAt: msAgo(HOUR) }),
				],
			};

			mockAPI({ '/players/#P1': profile, '/players/#P1/battlelog': mockResponse(500, { reason: 'unknownException' }) });

			const err = await server.battleCollector.pollDuePlayers().catch((err) => err);
			assert.instanceOf(err, Error);
			assert.containSubset(await getPlayer('#P1'), { leagueTier: 30, leagueWeekStart: lastWeek }, 'profile is only saved with the battles');

			mockAPI({ '/players/#P1': profile, '/players/#P1/battlelog': battleLog });

			await server.battleCollector.pollDuePlayers();

			assert.deepEqual(
				(await getBattles()).map((battle) => battle.leagueTier),
				[30, 31]
			);
			assert.containSubset(await getPlayer('#P1'), { leagueTier: 31, leagueWeekStart: weekStart });
		});

		it('should untrack players who no longer exist', async function () {
			await trackPlayer('#GONE');
			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			mockAPI({ '/players/#P1/battlelog': { items: [] } });

			await server.battleCollector.pollDuePlayers();

			assert.deepEqual(await getTrackedTags(), ['#P1']);
		});

		it('should untrack players whose profile has negative trophies, and carry on', async function () {
			// A day old, so their profile is refreshed
			const stale = { townHall: 18, leagueTier: 36, trophies: 5185, profileFetchedAt: msAgo(DAY + HOUR) };
			await trackPlayer('#NEGATIVE', stale);
			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			const calls = mockAPI({
				'/players/#NEGATIVE': rawPlayer('#NEGATIVE', 18, 36, '#0', { trophies: -169 }),
				'/players/#P1/battlelog': { items: [rawBattle({ attack: true, opponent: '#OPP', battleAt: msAgo(HOUR) })] },
			});

			// Without failing the whole pass, which their trophies not fitting the column would
			await server.battleCollector.pollDuePlayers();

			assert.deepEqual(await getTrackedTags(), ['#P1']);
			assert.lengthOf(await getBattles(), 1);
			assert.isFalse(
				calls.some((call) => clashPath(call.url) === '/players/#NEGATIVE/battlelog'),
				'their battle log is not read'
			);
		});

		it('should skip a player whose response is unexpected, and carry on', async function () {
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() };

			await trackPlayer('#BAD', profiled);
			await trackPlayer('#P1', profiled);

			const calls = mockAPI({
				'/players/#BAD/battlelog': { items: 'unexpected' },
				'/players/#P1/battlelog': { items: [rawBattle({ attack: true, opponent: '#OPP', battleAt: msAgo(HOUR) })] },
			});

			await server.battleCollector.pollDuePlayers();

			// Not marked as polled, as their log wasn't read
			assert.isNull((await getPlayer('#BAD'))?.lastPolledAt);
			assert.lengthOf(await getBattles(), 1);

			// Left out for a while, rather than tried again straight away
			await server.battleCollector.pollDuePlayers();

			assert.lengthOf(calls, 2);
		});

		it('should leave players due when the API fails as a whole', async function () {
			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			mockAPI({ '/players/#P1/battlelog': mockResponse(403, { reason: 'accessDenied.invalidIp' }) });

			const err = await server.battleCollector.pollDuePlayers().catch((err) => err);
			assert.instanceOf(err, Error);
			assert.isNull((await getPlayer('#P1'))?.lastPolledAt);
		});

		it('should skip a player who keeps failing, so they do not stall everyone else', async function () {
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() };

			// Never polled, so always first in line
			await trackPlayer('#STUCK', profiled);
			await trackPlayer('#P1', { ...profiled, lastPolledAt: msAgo(DAY * 2) });

			const calls = mockAPI({
				'/players/#STUCK/battlelog': mockResponse(500, { reason: 'unknownException' }),
				'/players/#P1/battlelog': { items: [rawBattle({ attack: true, opponent: '#OPP', battleAt: msAgo(HOUR) })] },
			});

			for (let i = 0; i < 2; i++) {
				const err = await server.battleCollector.pollDuePlayers().catch((err) => err);
				assert.instanceOf(err, Error);
				assert.isNull((await getPlayer('#STUCK'))?.lastPolledAt);
			}
			assert.lengthOf(await getBattles(), 0);

			await server.battleCollector.pollDuePlayers();

			// Not marked as polled, as their log wasn't read
			assert.isNull((await getPlayer('#STUCK'))?.lastPolledAt);
			assert.lengthOf(await getBattles(), 1);

			// Left out for a while, rather than tried again straight away
			const callsBefore = calls.length;
			await server.battleCollector.pollDuePlayers();

			assert.lengthOf(calls, callsBefore);
		});
	});

	describe('Pausing', function () {
		it('should stop polling a batch once requests are paused, leaving the rest due', async function () {
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() };

			await trackPlayer('#P1', { ...profiled, lastPolledAt: msAgo(DAY * 2) });
			await trackPlayer('#P2', { ...profiled, lastPolledAt: msAgo(DAY + HOUR) });

			const calls = mockFetch(() => {
				// Paused while the first is in-flight
				server.clashAPI.pause();
				return mockResponse(200, { items: [] });
			});

			await server.battleCollector.pollDuePlayers();

			assert.lengthOf(calls, 1);
			assert.isTrue(+(await getPlayer('#P1'))!.lastPolledAt! > +msAgo(HOUR));
			assert.isTrue(+(await getPlayer('#P2'))!.lastPolledAt! < +msAgo(DAY));
		});

		it('should wait while paused, and carry on once resumed', async function () {
			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			const calls = mockAPI({ '/players/#P1/battlelog': { items: [] } });
			const collector = new BattleCollector(server, { enabled: true, config: { discoveryInterval: DAY, idleDelay: DAY } });

			// Discovery isn't what's being tested
			collector.discoverPlayers = async () => {};

			server.clashAPI.pause();
			collector.start();
			await vi.waitUntil(() => collector.status.activity === 'paused');
			assert.lengthOf(calls, 0);

			server.clashAPI.resume();
			collector.wake();
			await vi.waitUntil(() => collector.status.activity === 'idle');
			assert.lengthOf(calls, 1);
			assert.equal(collector.status.totals.players, 1);

			await collector.dispose();
			assert.equal(collector.status.activity, 'stopped');
		});
	});

	describe('Requesting discovery', function () {
		it('should run discovery straight away when requested, rather than when next due', async function () {
			const collector = new BattleCollector(server, { enabled: true, config: { discoveryInterval: DAY, idleDelay: DAY } });
			let runs = 0;
			collector.discoverPlayers = async () => {
				runs++;
			};

			collector.start();
			await vi.waitUntil(() => collector.status.activity === 'idle');
			assert.equal(runs, 1);

			collector.requestDiscovery();
			await vi.waitUntil(() => runs === 2 && collector.status.activity === 'idle');

			await collector.dispose();
		});

		it('should cut a batch of polling short, leaving the rest due', async function () {
			await trackPlayer('#P1', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() });

			const calls = mockAPI({ '/players/#P1/battlelog': { items: [] } });
			const collector = new BattleCollector(server, { enabled: false });

			collector.requestDiscovery();
			assert.equal(await collector.pollDuePlayers(), 1);
			assert.lengthOf(calls, 0);
			assert.equal((await collector.getPollingStatus()).neverPolled, 1);
		});
	});

	describe('Status', function () {
		it('should report how far behind polling is', async function () {
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date() };

			await trackPlayer('#NEW', profiled);
			await trackPlayer('#RECENT', { ...profiled, lastPolledAt: msAgo(HOUR) });
			await trackPlayer('#IDLE', { ...profiled, lastPolledAt: msAgo(DAY + HOUR * 3) });
			// Attacked recently, so due 6 hours after being polled
			await trackPlayer('#ACTIVE', { ...profiled, lastPolledAt: msAgo(HOUR * 7) });

			await insertBattle('#ACTIVE', msAgo(HOUR * 8));

			const status = await server.battleCollector.getPollingStatus();

			assert.deepEqual({ ...status, maxOverdueMs: undefined }, { tracked: 4, neverPolled: 1, due: 2, maxOverdueMs: undefined });
			// #IDLE, by about 3 hours
			assert.approximately(status.maxOverdueMs, HOUR * 3, MINUTE);
		});
	});

	describe('Re-parsing', function () {
		it('should give battles without an archetype one (and their troop housing), once their army is understood', async function () {
			await insertBattle('#P1', msAgo(HOUR * 2), { archetypeId: null });
			await insertBattle('#P1', msAgo(HOUR), { archetypeId: null, shareCode: ARMY_UNKNOWN });

			await server.battleCollector.reparseUnknownBattles();

			const [known, unknown] = await getBattles();
			assert.isNumber(known.archetypeId);
			assert.strictEqual(known.troopHousing, 352);
			assert.isNull(unknown.archetypeId);
			assert.isNull(unknown.troopHousing);

			const archetype = await server.db.selectFrom('api_archetypes').where('id', '=', known.archetypeId).selectAll().executeTakeFirst();
			assert.match(archetype!.signature, /^v1:th18:/);
		});
	});

	describe('Discovery', function () {
		const TEST_CONFIG: Partial<BattleCollectorConfig> = {
			// TH19 (and any newer) gets none, rather than taking TH18's
			townHallQuotas: { 19: 0, 18: 2, 17: 2 },
			rankingCountriesPerRun: 0,
		};

		let originalConfig: BattleCollectorConfig;
		let originalFloors: Record<number, number>;

		beforeAll(function () {
			// Changed in place, as it would be while running
			originalConfig = { ...server.battleCollector.config };
			Object.assign(server.battleCollector.config, TEST_CONFIG);
			// No tier floors, so tiers only decide who replaces who (floors have their own test)
			originalFloors = server.liveMeta.config.proTierFloors;
			server.liveMeta.config.proTierFloors = {};
		});

		afterEach(function () {
			Object.assign(server.battleCollector.config, TEST_CONFIG);
			server.liveMeta.config.proTierFloors = {};
		});

		afterAll(function () {
			Object.assign(server.battleCollector.config, originalConfig);
			server.liveMeta.config.proTierFloors = originalFloors;
		});

		it('should track players while their town hall has room', async function () {
			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([
					{ tag: '#R1', tier: 36 },
					{ tag: '#R2', tier: 35 },
					{ tag: '#TH17', tier: 33 },
					{ tag: '#TH16', tier: 30 },
				]),
				'/players/#R1': rawPlayer('#R1', 18, 36),
				'/players/#R2': rawPlayer('#R2', 18, 35),
				'/players/#TH17': rawPlayer('#TH17', 17, 33),
				// Past the quotas, so not tracked
				'/players/#TH16': rawPlayer('#TH16', 16, 30),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#R1', '#R2', '#TH17']);
			assert.containSubset(server.battleCollector.status.lastDiscovery, { added: 3, replaced: 0, candidates: 4 });
			assert.containSubset(await getPlayer('#TH17'), { townHall: 17, leagueTier: 33 });
			assert.instanceOf((await getPlayer('#TH17'))?.profileFetchedAt, Date);
		});

		it('should not track players whose profile has negative trophies', async function () {
			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([
					{ tag: '#R1', tier: 36 },
					{ tag: '#NEGATIVE', tier: 36 },
				]),
				'/players/#R1': rawPlayer('#R1', 18, 36),
				'/players/#NEGATIVE': rawPlayer('#NEGATIVE', 18, 36, '#0', { trophies: -169 }),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#R1']);
			assert.containSubset(server.battleCollector.status.lastDiscovery, { added: 1, replaced: 0 });
		});

		it('should give a town hall newer than every quota the newest quota', async function () {
			// As if TH18 was just released, before its quota is set
			server.battleCollector.config.townHallQuotas = { 17: 1, 16: 1 };

			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([
					{ tag: '#TH18', tier: 36 },
					{ tag: '#TH17', tier: 33 },
					{ tag: '#TH15', tier: 25 },
				]),
				'/players/#TH18': rawPlayer('#TH18', 18, 36),
				'/players/#TH17': rawPlayer('#TH17', 17, 33),
				// Older than every quota, so not tracked
				'/players/#TH15': rawPlayer('#TH15', 15, 25),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#TH17', '#TH18']);
		});

		it('should replace the lowest tier player of a full town hall with a higher tier one', async function () {
			await trackPlayer('#T36', { townHall: 18, leagueTier: 36 });
			await trackPlayer('#T30', { townHall: 18, leagueTier: 30 });
			await trackPlayer('#A17', { townHall: 17, leagueTier: 20 });
			await trackPlayer('#B17', { townHall: 17, leagueTier: 25 });

			const calls = mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([
					{ tag: '#HIGHER', tier: 33 },
					{ tag: '#LOWER', tier: 19 },
				]),
				'/players/#HIGHER': rawPlayer('#HIGHER', 18, 33),
				'/players/#LOWER': rawPlayer('#LOWER', 17, 19),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#A17', '#B17', '#HIGHER', '#T36']);
			// Lower than every town hall's lowest, so couldn't be placed anywhere, and isn't even checked
			assert.notInclude(
				calls.map((call) => clashPath(call.url)),
				'/players/#LOWER'
			);
		});

		it("should not track players below their town hall's tier floor, even with room", async function () {
			server.liveMeta.config.proTierFloors = { 17: 31 };

			const calls = mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([
					{ tag: '#AT', tier: 31 },
					{ tag: '#BELOW', tier: 30 },
					// Ranked below the floor, but at TH18, which has none
					{ tag: '#TH18', tier: 30 },
				]),
				'/players/#AT': rawPlayer('#AT', 17, 31),
				'/players/#BELOW': rawPlayer('#BELOW', 17, 30),
				'/players/#TH18': rawPlayer('#TH18', 18, 30),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#AT', '#TH18']);
			assert.containSubset(server.battleCollector.status.lastDiscovery, { added: 2, freeSlots: 2 });

			// Its town hall wasn't known until its profile was read, so it was still checked
			assert.include(
				calls.map((call) => clashPath(call.url)),
				'/players/#BELOW'
			);
		});

		it("should not check candidates known to be below their town hall's tier floor", async function () {
			server.liveMeta.config.proTierFloors = { 17: 31 };
			await trackPlayer('#P1');

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 36, '#0', { clanTag: '#FLOOR_CLAN' }),
				'/players/#P1/battlelog': { items: [] },
			});

			// Polling sees their clan
			await server.battleCollector.pollDuePlayers();

			const calls = mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([]),
				'/clans/#FLOOR_CLAN/members': {
					items: [rawClanMember('#P1', 18, 36), rawClanMember('#AT', 17, 31), rawClanMember('#BELOW', 17, 30)],
				},
				'/players/#AT': rawPlayer('#AT', 17, 31),
				'/players/#BELOW': rawPlayer('#BELOW', 17, 30),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#AT', '#P1']);
			assert.notInclude(
				calls.map((call) => clashPath(call.url)),
				'/players/#BELOW'
			);
		});

		it('should check candidates for the emptiest town halls first', async function () {
			Object.assign(server.battleCollector.config, { maxProfileChecks: 1 });

			await trackPlayer('#T18', { townHall: 18, leagueTier: 36 });
			await insertBattle('#D18', msAgo(HOUR), { attackerTh: 18 });
			await insertBattle('#D17', msAgo(HOUR), { attackerTh: 17 });

			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([]),
				'/players/#D18': rawPlayer('#D18', 18, 36),
				'/players/#D17': rawPlayer('#D17', 17, 30),
			});

			await server.battleCollector.discoverPlayers();

			// TH18 is half full, TH17 empty
			assert.deepEqual(await getTrackedTags(), ['#D17', '#T18']);
		});

		it('should track attackers seen in defenses', async function () {
			await insertBattle('#ATTACKER', msAgo(HOUR), { attackerTh: 17 });

			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([]),
				'/players/#ATTACKER': rawPlayer('#ATTACKER', 17, 31),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#ATTACKER']);
		});

		it("should track members of tracked players' league groups", async function () {
			await trackPlayer('#P1');

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 17, 33, '#GROUP'),
				'/players/#P1/battlelog': { items: [] },
			});

			// Polling sees their group
			await server.battleCollector.pollDuePlayers();

			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([]),
				[`/leaguegroup/#GROUP/${LEAGUE_SEASON_ID}?playerTag=#P1`]: {
					members: [
						{ playerTag: '#P1', leagueTrophies: 100, attackWinCount: 1, attackLoseCount: 0 },
						{ playerTag: '#MEMBER', leagueTrophies: 90, attackWinCount: 1, attackLoseCount: 0 },
					],
				},
				'/players/#MEMBER': rawPlayer('#MEMBER', 17, 33),
			});
			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#MEMBER', '#P1']);
		});

		it("should track members of tracked players' clans, only checking those who could be placed", async function () {
			await trackPlayer('#P1');

			mockAPI({
				'/players/#P1': rawPlayer('#P1', 18, 36, '#0', { clanTag: '#CLAN' }),
				'/players/#P1/battlelog': { items: [] },
			});

			// Polling sees their clan
			await server.battleCollector.pollDuePlayers();

			const calls = mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([]),
				'/clans/#CLAN/members': {
					items: [rawClanMember('#P1', 18, 36), rawClanMember('#TH17', 17, 33), rawClanMember('#TH16', 16, 30)],
				},
				'/players/#TH17': rawPlayer('#TH17', 17, 33),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#P1', '#TH17']);
			// Past the quotas, so not even checked
			assert.notInclude(
				calls.map((call) => clashPath(call.url)),
				'/players/#TH16'
			);

			// Not read again straight away
			const again = mockAPI({ '/locations/global/rankings/players?limit=200': rawRankings([]) });
			await server.battleCollector.discoverPlayers();
			assert.notInclude(
				again.map((call) => clashPath(call.url)),
				'/clans/#CLAN/members'
			);
		});

		it('should not replace players of a full town hall with ones in the same tier, however many more trophies they have', async function () {
			await trackPlayer('#LOW', { townHall: 18, leagueTier: 36, trophies: 5000 });
			await trackPlayer('#HIGH', { townHall: 18, leagueTier: 36, trophies: 5800 });

			mockAPI({
				'/locations/global/rankings/players?limit=200': rawRankings([{ tag: '#TOP', tier: 36, trophies: 6000 }]),
				'/players/#TOP': rawPlayer('#TOP', 18, 36, '#0', { trophies: 6000 }),
			});

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#HIGH', '#LOW']);
		});

		it('should untrack players who stopped attacking', async function () {
			const profiled = { townHall: 18, leagueTier: 36, profileFetchedAt: new Date(), addedTime: msAgo(DAY * 8) };

			await trackPlayer('#ACTIVE', { ...profiled, lastPolledAt: msAgo(HOUR) });
			await trackPlayer('#INACTIVE', { ...profiled, lastPolledAt: msAgo(HOUR) });
			// Not polled lately (e.g. the server was down), so their battles may not be known yet
			await trackPlayer('#UNPOLLED', { ...profiled, lastPolledAt: msAgo(DAY * 3) });
			await trackPlayer('#NEW', { townHall: 17, leagueTier: 31, lastPolledAt: msAgo(HOUR) });

			await insertBattle('#ACTIVE', msAgo(DAY * 6));
			await insertBattle('#INACTIVE', msAgo(DAY * 8));

			mockAPI({ '/locations/global/rankings/players?limit=200': rawRankings([]) });

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#ACTIVE', '#NEW', '#UNPOLLED']);
		});

		it('should not untrack players who were skipped rather than polled', async function () {
			// Last polled before the API started failing, so their battles since aren't known
			await trackPlayer('#SKIPPED', { townHall: 18, leagueTier: 36, profileFetchedAt: new Date(), addedTime: msAgo(DAY * 8), lastPolledAt: msAgo(DAY * 2) });

			mockAPI({
				'/players/#SKIPPED/battlelog': mockResponse(403, { reason: 'accessDenied.invalidIp' }),
				'/locations/global/rankings/players?limit=200': rawRankings([]),
			});

			// Fails until they're skipped
			for (let i = 0; i < 3; i++) {
				await server.battleCollector.pollDuePlayers().catch(() => {});
			}
			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#SKIPPED']);
		});

		it('should trim town halls over quota, lowest tier first', async function () {
			await trackPlayer('#T36', { townHall: 18, leagueTier: 36 });
			await trackPlayer('#T34', { townHall: 18, leagueTier: 34 });
			await trackPlayer('#T35', { townHall: 18, leagueTier: 35 });
			// Past the quotas, so not tracked at all
			await trackPlayer('#TH16', { townHall: 16, leagueTier: 36 });

			mockAPI({ '/locations/global/rankings/players?limit=200': rawRankings([]) });

			await server.battleCollector.discoverPlayers();

			assert.deepEqual(await getTrackedTags(), ['#T35', '#T36']);
		});
	});
});

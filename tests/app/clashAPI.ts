import { setTimeout } from 'node:timers/promises';
import { describe, it, afterEach, vi } from 'vitest';
import z from 'zod';
import {
	ClashAPI,
	ClashAPIError,
	ClashMaintenanceError,
	ClashNotFoundError,
	ClashPausedError,
	type ClashAPILimits,
	type ClashAPIRetries,
} from '#server/clash/ClashAPI.ts';
import { assert, hangUntilAborted, inSequence, mockFetch, mockResponse, type MockResponse } from '../testutil';

const FAST_LIMITS: Partial<ClashAPILimits> = {
	maxPerSecond: 1000,
};

const FAST_RETRIES: Partial<ClashAPIRetries> = {
	baseDelay: 1,
};

/**
 * Creates an API whose requests all get the response given, recording each request made.
 *
 * Stubs `fetch` so no real network requests are made.
 */
function createAPI(status: number, body: unknown, token = 'test-token') {
	const responses = [mockResponse(status, body)];
	return createSequenceAPI(responses, { token });
}

/**
 * Creates an API whose requests get each response given in turn, recording each request made.
 */
function createSequenceAPI(
	responses: MockResponse[],
	options: { token?: string; limits?: Partial<ClashAPILimits>; retries?: Partial<ClashAPIRetries>; maintenancePause?: number } = {}
) {
	const { token = 'test-token', limits, retries, maintenancePause } = options;

	const sequenceFn = inSequence(responses);
	const calls = mockFetch(sequenceFn);

	const api = new ClashAPI({ token, limits: { ...FAST_LIMITS, ...limits }, retries: { ...FAST_RETRIES, ...retries }, maintenancePause });

	return { api, calls };
}

const testSchema = z.object({ name: z.string() });

afterEach(function () {
	vi.unstubAllGlobals();
});

describe('Clash API', function () {
	describe('Request', function () {
		it('should send the token and return the validated response', async function () {
			const { api, calls } = createAPI(200, { name: 'test', extra: 1 });

			const data = await api.request('/test', testSchema);
			assert.deepEqual(data, { name: 'test' });
			assert.lengthOf(calls, 1);
			assert.equal(calls[0].url, 'https://api.clashofclans.com/v1/test');
			const headers = calls[0].init?.headers as Record<string, string>;
			assert.equal(headers.Authorization, 'Bearer test-token');
		});

		it('should fail without a token', async function () {
			const { api, calls } = createAPI(200, { name: 'test' }, '');

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.lengthOf(calls, 0);
		});

		it('should throw a distinct error for not found', async function () {
			const { api } = createAPI(404, { reason: 'notFound', message: 'Not found with tag #0' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashNotFoundError);
			assert.equal(err.status, 404);
			assert.equal(err.reason, 'notFound');
			assert.include(err.message, 'Not found with tag #0');
		});

		it('should throw a distinct error for maintenance', async function () {
			const { api } = createAPI(503, { reason: 'inMaintenance' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashMaintenanceError);
			assert.equal(err.status, 503);
			assert.equal(err.reason, 'inMaintenance');
		});

		it('should throw on other failed requests, with the reason', async function () {
			const { api } = createAPI(403, { reason: 'accessDenied.invalidIp', message: 'Invalid authorization' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.notInstanceOf(err, ClashNotFoundError);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 403);
			assert.equal(err.reason, 'accessDenied.invalidIp');
		});

		it('should throw on failed requests without an error body', async function () {
			const { api } = createAPI(500, {});

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 500);
			assert.isUndefined(err.reason);
		});

		it('should throw on unexpected responses', async function () {
			const { api } = createAPI(200, { name: 1 });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 200);
			assert.include(err.message, 'Unexpected response');
		});

		it('should throw on invalid JSON', async function () {
			const { api } = createAPI(502, '<html>Bad Gateway</html>');

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 502);
		});

		it('should treat a 503 as maintenance even without a JSON body', async function () {
			const { api } = createAPI(503, '<html>Service Unavailable</html>');

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashMaintenanceError);
			assert.equal(err.status, 503);
		});

		it('should throw on network errors', async function () {
			const { api } = createSequenceAPI([new TypeError('fetch failed')]);

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 0);
			assert.include(err.message, 'fetch failed');
		});
	});

	// NOTE: the limiting itself is tested in `requestLimiter.ts`, this just tests
	// that the clash API applies it, so there is some (intentional) overlap.
	describe('Limits', function () {
		it('should limit requests in flight', async function () {
			let inFlight = 0;
			let maxInFlight = 0;
			mockFetch(async () => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await setTimeout(10);
				inFlight--;
				return mockResponse(200, { name: 'test' });
			});

			const api = new ClashAPI({ token: 'test-token', limits: { ...FAST_LIMITS, maxConcurrent: 2 } });

			const requests = Array.from({ length: 6 }, () => {
				return api.request('/test', testSchema);
			});
			await Promise.all(requests);

			assert.equal(maxInFlight, 2);
		});

		it('should abort requests that take too long, freeing their slot', async function () {
			mockFetch((call, index) => {
				if (index === 0) {
					return hangUntilAborted(call.init);
				}
				return mockResponse(200, { name: 'test' });
			});

			const api = new ClashAPI({
				token: 'test-token',
				limits: { ...FAST_LIMITS, maxConcurrent: 1, requestTimeout: 20 },
				// Otherwise the timed out request would be retried, and succeed
				retries: { maxRetries: 0 },
			});

			const [stuck, next] = await Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);

			assert.equal(stuck.status, 'rejected');
			const err = (stuck as PromiseRejectedResult).reason;
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 0);

			assert.equal(next.status, 'fulfilled');
		});
	});

	describe('Retries', function () {
		const ok = mockResponse(200, { name: 'test' });

		it('should retry network errors', async function () {
			const { api, calls } = createSequenceAPI([new TypeError('fetch failed'), ok]);

			const data = await api.request('/test', testSchema);
			assert.deepEqual(data, { name: 'test' });
			assert.lengthOf(calls, 2);
		});

		for (const status of [429, 502, 504]) {
			it(`should retry a ${status}, giving up after the max retries`, async function () {
				const { api, calls } = createSequenceAPI([mockResponse(status)], { retries: { maxRetries: 2 } });

				const err = await api.request('/test', testSchema).catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
				assert.equal(err.status, status);
				assert.lengthOf(calls, 3);
			});
		}

		for (const status of [400, 403, 404, 500, 503]) {
			it(`should not retry a ${status}`, async function () {
				const { api, calls } = createSequenceAPI([mockResponse(status), ok]);

				const err = await api.request('/test', testSchema).catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
				assert.lengthOf(calls, 1);
			});
		}

		it('should not wait longer than the max delay', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(502), ok], {
				retries: { baseDelay: 10 * 1000, maxDelay: 20 },
			});

			await api.request('/test', testSchema);

			assert.lengthOf(calls, 2);

			// 10-20ms, as the delay is randomised by up to half (allowing a little give)
			const delay = calls[1].startedAt - calls[0].startedAt;
			assert.isAtLeast(delay, 9);
			assert.isBelow(delay, 100);
		});

		it('should pause every request on a 429', async function () {
			// The pause is 25-50ms, as the delay is randomised by up to half
			const { api, calls } = createSequenceAPI([mockResponse(429), ok], { retries: { baseDelay: 50 } });

			const rateLimited = api.request('/test', testSchema);
			await setTimeout(10);
			const other = api.request('/test', testSchema);
			await Promise.all([rateLimited, other]);

			assert.lengthOf(calls, 3);
			for (const call of calls.slice(1)) {
				// Allow a little give
				assert.isAtLeast(call.startedAt - calls[0].startedAt, 24);
			}
		});
	});

	describe('Maintenance', function () {
		const ok = mockResponse(200, { name: 'test' });

		it('should not send requests for a while after a maintenance response', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(503, { reason: 'inMaintenance' }), ok], { maintenancePause: 30 });

			const maintenance = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(maintenance, ClashMaintenanceError);

			const paused = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(paused, ClashMaintenanceError);
			assert.lengthOf(calls, 1);
			assert.isAbove(api.maintenanceRemaining, 0);
			assert.isAtMost(api.maintenanceRemaining, 30);

			await setTimeout(40);
			assert.equal(api.maintenanceRemaining, 0);
			const data = await api.request('/test', testSchema);
			assert.deepEqual(data, { name: 'test' });
			assert.lengthOf(calls, 2);
		});

		it('should not send requests queued before a maintenance response', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(503), ok], { limits: { maxConcurrent: 1 } });

			const results = await Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);
			for (const result of results) {
				assert.equal(result.status, 'rejected');
				assert.instanceOf((result as PromiseRejectedResult).reason, ClashMaintenanceError);
			}
			assert.lengthOf(calls, 1);
		});
	});

	describe('Stats', function () {
		it('should count requests sent, retries and failures by status', async function () {
			const { api } = createSequenceAPI([mockResponse(429), mockResponse(200, { name: 'test' }), mockResponse(404), mockResponse(200, { unexpected: true })]);

			await api.request('/test', testSchema);
			await api.request('/test', testSchema).catch(() => {});
			await api.request('/test', testSchema).catch(() => {});

			const { sent, retries, failures, lastFailure } = api.stats;
			assert.equal(sent, 4);
			assert.equal(retries, 1);
			assert.deepEqual(failures, { 200: 1, 404: 1, 429: 1 });
			assert.include(lastFailure?.message, 'Unexpected response');
		});

		it('should not count requests not sent', async function () {
			const { api } = createAPI(200, { name: 'test' });

			api.pause();
			await api.request('/test', testSchema).catch(() => {});

			assert.equal(api.stats.sent, 0);
			assert.deepEqual(api.stats.failures, {});
		});
	});

	describe('Pause', function () {
		const ok = mockResponse(200, { name: 'test' });

		it('should not send requests while paused, until resumed', async function () {
			const { api, calls } = createSequenceAPI([ok]);

			api.pause();
			assert.isTrue(api.paused);
			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashPausedError);
			assert.lengthOf(calls, 0);

			api.resume();
			assert.deepEqual(await api.request('/test', testSchema), { name: 'test' });
			assert.lengthOf(calls, 1);
		});

		it('should not send requests queued before pausing', async function () {
			const { api, calls } = createSequenceAPI([ok], { limits: { maxPerSecond: 10 } });

			const requests = Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);
			await setTimeout(10);
			api.pause();
			const [first, second] = await requests;

			// The first starts straight away, the second waits its turn
			assert.equal(first.status, 'fulfilled');
			assert.instanceOf((second as PromiseRejectedResult).reason, ClashPausedError);
			assert.lengthOf(calls, 1);
		});

		it('should not retry once paused', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(502), ok], { retries: { baseDelay: 20 } });

			const request = api.request('/test', testSchema);
			await setTimeout(5);
			api.pause();

			assert.instanceOf(await request.catch((err) => err), ClashPausedError);
			assert.lengthOf(calls, 1);
		});
	});

	describe('Dispose', function () {
		it('should abort requests in-flight when disposing', async function () {
			const calls = mockFetch((call) => {
				return hangUntilAborted(call.init);
			});

			const api = new ClashAPI({ token: 'test-token', limits: FAST_LIMITS });

			const request = api.request('/test', testSchema);
			await setTimeout(10);
			await api.dispose();

			const err = await request.catch((err) => err);
			assert.equal(err.name, 'AbortError');
			assert.lengthOf(calls, 1);
		});

		it('should not send requests made after disposing', async function () {
			const { api, calls } = createAPI(200, { name: 'test' });

			await api.dispose();

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.equal(err.name, 'AbortError');
			assert.lengthOf(calls, 0);
		});

		it('should stop requests waiting to retry', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(502)], { retries: { baseDelay: 10 * 1000 } });

			const request = api.request('/test', testSchema);
			await setTimeout(10);
			await api.dispose();

			const err = await request.catch((err) => err);
			assert.equal(err.name, 'AbortError');
			assert.lengthOf(calls, 1);
		});
	});

	describe('Endpoints', function () {
		describe('League tiers', function () {
			it('should return every league tier with its tier number', async function () {
				const icons = { small: 'https://api-assets.clashofclans.com/small.png', large: 'https://api-assets.clashofclans.com/large.png' };
				const mockData = {
					items: [
						{ id: 105000000, name: 'Unranked', iconUrls: icons },
						{ id: 105000033, name: 'Electro League 33', iconUrls: icons },
						{ id: 105000036, name: 'Legend I', iconUrls: icons },
					],
					paging: { cursors: {} },
				};
				const { api, calls } = createAPI(200, mockData);

				const tiers = await api.getLeagueTiers();
				assert.deepEqual(tiers, [
					{ id: 105000000, tier: 0, name: 'Unranked' },
					{ id: 105000033, tier: 33, name: 'Electro League 33' },
					{ id: 105000036, tier: 36, name: 'Legend I' },
				]);
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/leaguetiers']
				);
			});

			it('should reject unexpected tier IDs', async function () {
				const { api } = createAPI(200, { items: [{ id: 29000000, name: 'Unranked' }] });

				const err = await api.getLeagueTiers().catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
			});
		});

		describe('Locations', function () {
			it('should return every location, countries and wider areas', async function () {
				const mockData = {
					items: [
						{ id: 32000000, name: 'Europe', isCountry: false },
						{ id: 32000249, name: 'United States', isCountry: true, countryCode: 'US' },
					],
				};
				const { api, calls } = createAPI(200, mockData);

				const locations = await api.getLocations();
				assert.deepEqual(locations, [
					{ id: 32000000, name: 'Europe', isCountry: false },
					{ id: 32000249, name: 'United States', isCountry: true },
				]);
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/locations']
				);
			});
		});

		describe('Player rankings', function () {
			it('should return ranked players without their names', async function () {
				const legendI = { id: 105000036, name: 'Legend I', iconUrls: {} };
				const mockData = {
					items: [
						{
							tag: '#YV9PYY8C',
							name: 'Player 1',
							expLevel: 234,
							trophies: 5624,
							attackWins: 944,
							defenseWins: 29,
							rank: 1,
							previousRank: 4,
							clan: { tag: '#2J1YUGCCY', name: 'Clan', badgeUrls: {} },
							leagueTier: legendI,
						},
						{ tag: '#2PP', name: 'Player 2', expLevel: 200, trophies: 5600, attackWins: 900, defenseWins: 20, rank: 2, previousRank: 1, leagueTier: legendI },
					],
					paging: { cursors: { after: 'eyJwb3MiOjJ9' } },
				};
				const { api, calls } = createAPI(200, mockData);

				const rankings = await api.getPlayerRankings('global', 2);
				const leagueTier = { id: 105000036, tier: 36, name: 'Legend I' };
				assert.deepEqual(rankings, [
					{ tag: '#YV9PYY8C', rank: 1, trophies: 5624, leagueTier },
					{ tag: '#2PP', rank: 2, trophies: 5600, leagueTier },
				]);
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/locations/global/rankings/players?limit=2']
				);
			});

			it('should request a location by its ID', async function () {
				const { api, calls } = createAPI(200, { items: [] });

				await api.getPlayerRankings(32000006, 100);
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/locations/32000006/rankings/players?limit=100']
				);
			});

			it('should reject players without a league tier', async function () {
				const { api } = createAPI(200, { items: [{ tag: '#2PP', name: 'Player', trophies: 5000, rank: 1 }] });

				const err = await api.getPlayerRankings('global', 1).catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
			});
		});

		describe('Player', function () {
			function profile(overrides: Record<string, unknown> = {}) {
				const legendI = { id: 105000036, name: 'Legend I', iconUrls: {} };
				return {
					tag: '#YV9PYY8C',
					name: 'Player',
					townHallLevel: 18,
					expLevel: 234,
					trophies: 5624,
					clan: { tag: '#2J2YUGCCY', name: 'Clan', badgeUrls: {} },
					leagueTier: legendI,
					currentLeagueGroupTag: '#0',
					currentLeagueSeasonId: 1791176400,
					previousLeagueGroupTag: '#80VC9J0',
					previousLeagueSeasonId: 1790571600,
					troops: [],
					heroes: [],
					...overrides,
				};
			}

			it('should return a player', async function () {
				const { api, calls } = createAPI(200, profile());

				const player = await api.getPlayer('#YV9PYY8C');
				assert.deepEqual(player, {
					tag: '#YV9PYY8C',
					townHall: 18,
					leagueTier: { id: 105000036, tier: 36, name: 'Legend I' },
					trophies: 5624,
					clanTag: '#2J2YUGCCY',
					leagueGroup: null,
					leagueWeekStart: null,
				});
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/players/%23YV9PYY8C']
				);
			});

			it("should return the player's current league group", async function () {
				const electro33 = { id: 105000033, name: 'Electro League 33', iconUrls: {} };
				const { api } = createAPI(200, profile({ leagueTier: electro33, currentLeagueGroupTag: '#2QRLQQ9' }));

				const player = await api.getPlayer('#YV9PYY8C');
				assert.deepEqual(player.leagueGroup, { tag: '#2QRLQQ9', seasonId: 1791176400 });
				// The season ID is when the week started
				assert.deepEqual(player.leagueWeekStart, new Date('2026-10-05T05:00:00Z'));
			});

			it('should give no league group when the field is missing (as in Legend I)', async function () {
				const data = profile({ currentLeagueSeasonId: 0 });
				delete (data as Record<string, unknown>).currentLeagueGroupTag;
				const { api } = createAPI(200, data);

				const player = await api.getPlayer('#YV9PYY8C');
				assert.isNull(player.leagueGroup);
				assert.isNull(player.leagueWeekStart);
			});

			it('should throw a not found error for missing players', async function () {
				const { api } = createAPI(404, { reason: 'notFound', message: 'Not found with tag #2PP' });

				const err = await api.getPlayer('#2PP').catch((err) => err);
				assert.instanceOf(err, ClashNotFoundError);
			});
		});

		describe('Battle log', function () {
			function entry(overrides: Record<string, unknown> = {}) {
				const loot = [{ name: 'Elixir', amount: 0 }];
				return {
					battleType: 'legend',
					attack: true,
					armyShareCode: 'h0p9e14_32u5x7-5x80s4x2-1x120',
					opponentPlayerTag: '#8UPYJCU2J',
					opponentName: 'Opponent',
					opponentTownHallLevel: 17,
					stars: 3,
					destructionPercentage: 100,
					lootedResources: loot,
					extraLootedResources: loot,
					availableLoot: loot,
					battleTime: 142,
					battleTimestamp: '20261013T055527.000Z',
					...overrides,
				};
			}

			it('should return normalised battles', async function () {
				const { api, calls } = createAPI(200, { items: [entry()] });

				const log = await api.getBattleLog('#YV9PYY8C');
				assert.deepEqual(log, [
					{
						battleType: 'legend',
						attack: true,
						opponentTag: '#8UPYJCU2J',
						opponentTownHall: 18,
						armyShareCode: 'h0p9e14_32u5x7-5x80s4x2-1x120',
						stars: 3,
						destructionPercentage: 100,
						durationSeconds: 142,
						battleAt: new Date('2026-10-13T05:55:27.000Z'),
					},
				]);
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/players/%23YV9PYY8C/battlelog']
				);
			});

			it('should normalise battle types', async function () {
				const types = ['legend', 'ranked', 'homeVillage', 'RANKED', 'HOME_VILLAGE', 'friendly'];
				const { api } = createAPI(200, { items: types.map((battleType) => entry({ battleType })) });

				const log = await api.getBattleLog('#YV9PYY8C');
				assert.deepEqual(
					log.map((battle) => battle.battleType),
					['legend', 'ranked', 'homeVillage', 'ranked', 'homeVillage', 'other']
				);
			});

			it('should give a null army when the attacker deployed nothing', async function () {
				const { api } = createAPI(200, { items: [entry({ attack: false, armyShareCode: null, stars: 0, destructionPercentage: 0, battleTime: 180 })] });

				const [battle] = await api.getBattleLog('#YV9PYY8C');
				assert.equal(battle.armyShareCode, null);
			});

			it('should give a null opponent when there was none, keeping the rest of the log', async function () {
				// As returned for a ranked attack that never happened
				const empty = entry({
					battleType: 'ranked',
					armyShareCode: null,
					opponentPlayerTag: null,
					opponentName: null,
					opponentTownHallLevel: 0,
					stars: 0,
					destructionPercentage: 0,
					battleTime: 0,
				});
				const { api } = createAPI(200, { items: [entry(), empty] });

				const log = await api.getBattleLog('#YV9PYY8C');
				assert.lengthOf(log, 2);
				assert.containSubset(log[1], { opponentTag: null, opponentTownHall: null, armyShareCode: null });
			});

			it('should drop entries that are unexpected, keeping the rest of the log', async function () {
				const { api } = createAPI(200, {
					items: [entry({ battleTimestamp: '2026-10-13T05:55:27.000Z' }), entry({ stars: null }), entry({ opponentPlayerTag: '#KEPT' })],
				});

				const log = await api.getBattleLog('#YV9PYY8C');
				assert.deepEqual(
					log.map((battle) => battle.opponentTag),
					['#KEPT']
				);
			});

			it('should throw on an unexpected log', async function () {
				const { api } = createAPI(200, { items: 'unexpected' });

				const err = await api.getBattleLog('#YV9PYY8C').catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
			});
		});

		describe('Clan members', function () {
			function member(overrides: Record<string, unknown> = {}) {
				return {
					tag: '#QU0YLQYUL',
					name: 'Player',
					role: 'member',
					townHallLevel: 17,
					expLevel: 220,
					leagueTier: { id: 105000033, name: 'Electro League 33', iconUrls: {} },
					trophies: 1234,
					clanRank: 1,
					previousClanRank: 1,
					donations: 0,
					donationsReceived: 0,
					...overrides,
				};
			}

			it('should return members with their town hall and tier', async function () {
				const unranked = member({ tag: '#NOTIER', leagueTier: undefined });
				const { api, calls } = createAPI(200, { items: [member(), unranked] });

				const members = await api.getClanMembers('#2J2YUGCCY');
				assert.deepEqual(members, [
					{ tag: '#QU0YLQYUL', townHall: 17, leagueTier: { id: 105000033, tier: 33, name: 'Electro League 33' }, trophies: 1234 },
					{ tag: '#NOTIER', townHall: 17, leagueTier: null, trophies: 1234 },
				]);
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/clans/%232J2YUGCCY/members']
				);
			});
		});

		describe('League group', function () {
			const group = { tag: '#8URR2QQ', seasonId: 1791781200 };

			function member(overrides: Record<string, unknown> = {}) {
				return {
					playerTag: '#QU0YLQYUL',
					playerName: 'Player',
					clanTag: '#2RGUGCPVJ',
					clanName: 'Clan',
					leagueTrophies: 547,
					attackWinCount: 10,
					attackLoseCount: 0,
					defenseWinCount: 0,
					defenseLoseCount: 7,
					...overrides,
				};
			}

			it('should return the members of the group', async function () {
				const { api, calls } = createAPI(200, {
					members: [member(), member({ playerTag: '#2PP', leagueTrophies: 120, attackWinCount: 2, attackLoseCount: 3 })],
					attackLogs: [],
					defenseLogs: [],
				});

				const leagueGroup = await api.getLeagueGroup(group, '#YV9PYY8C');
				assert.deepEqual(leagueGroup, {
					members: [
						{ tag: '#QU0YLQYUL', trophies: 547, attackWins: 10, attackLosses: 0 },
						{ tag: '#2PP', trophies: 120, attackWins: 2, attackLosses: 3 },
					],
				});
				assert.deepEqual(
					calls.map((call) => call.url),
					['https://api.clashofclans.com/v1/leaguegroup/%238URR2QQ/1791781200?playerTag=%23YV9PYY8C']
				);
			});

			it('should throw for previous groups', async function () {
				const { api } = createAPI(500, { reason: 'unknownException' });

				const err = await api.getLeagueGroup(group, '#YV9PYY8C').catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
				assert.equal(err.reason, 'unknownException');
			});
		});
	});
});

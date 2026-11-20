import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import z from 'zod';
import { DEFAULT_METRIC_WEIGHTS } from '#server/api/ArmyMetricsAPI.ts';
import type { EditableCollectorConfig } from '#server/api/ClashAdminAPI.ts';
import type { EditableLiveMetaConfig } from '#server/api/LiveMetaAdminAPI.ts';
import { Server } from '#server/api/Server.ts';
import { DEFAULT_API_ARMY_CONFIG, type LiveMetaConfig } from '#server/clash/archetypeScoring.ts';
import { db } from '#server/db.ts';
import { getDatabaseStats } from '#server/dbStats.ts';
import { configSchema, overridesOf, parseOverrides } from '#server/settingsStore.ts';
import { ANNOUNCEMENT_DISMISSED_COOKIE, ANNOUNCEMENT_MAX_LENGTH } from '#shared/announcement.ts';
import { analyseShareCode } from '#shared/shareCode.ts';
import { DAY, HOUR, SECOND } from '#shared/utils.ts';
import { assert, createReq, createUsers, mockFetch, mockResponse, USER, USER_ADMIN } from '../testutil';

/** A real TH18 army */
const ARMY = 'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5';

describe('Admin', function () {
	let server: Server;
	let req: RequestEvent;
	let reqAdmin: RequestEvent;

	beforeAll(async function () {
		// With a token, as the Clash API tab needs one (e.g. for tier names), and collection disabled to control it
		server = new Server(db, {
			clash: { token: 'test-token' },
			battleCollector: { enabled: false },
		});
		await server.init();
		await createUsers(server);
		req = createReq(USER, server);
		reqAdmin = createReq(USER_ADMIN, server);

		// With a token, startup lists armies in the background, which would race with tests' battles
		await vi.waitFor(() => assert.isNotNull(server.liveMeta.lastRun), { timeout: 10_000 });
	});

	afterEach(function () {
		vi.unstubAllGlobals();
	});

	afterAll(async function () {
		await server.dispose();
	});

	describe('Settings store', function () {
		const schemas = { interval: z.number().int().min(10, 'Too short'), names: z.array(z.string()) };
		const defaults = { interval: 20, names: ['a'] };

		it('should only keep values that differ from their defaults', function () {
			assert.deepEqual(overridesOf({ interval: 20, names: ['a', 'b'] }, defaults), { names: ['a', 'b'] });
			assert.deepEqual(overridesOf(defaults, defaults), {});
		});

		it('should skip saved overrides that are no longer valid', function () {
			assert.deepEqual(parseOverrides({ interval: 5, names: ['b'], unknown: 1 }, schemas, 'test config'), { names: ['b'] });
			assert.deepEqual(parseOverrides(undefined, schemas, 'test config'), {});
			assert.deepEqual(parseOverrides([1], schemas, 'test config'), {});
		});

		it('should validate every field, and nothing else, keeping error messages', function () {
			const schema = configSchema(schemas, defaults);
			assert.deepEqual(schema.parse({ interval: 30, names: [] }), { interval: 30, names: [] });

			const result = schema.safeParse({ interval: 5, names: ['a'] });
			assert.isFalse(result.success);
			assert.deepEqual(z.flattenError(result.error!).fieldErrors, { interval: ['Too short'] });

			assert.isFalse(schema.safeParse({ interval: 30 }).success);
			assert.isFalse(schema.safeParse({ interval: 30, names: [], unknown: 1 }).success);
		});

		it('should let a field keep a default outside its limits', function () {
			const schema = configSchema(schemas, { ...defaults, interval: 1 });
			assert.deepEqual(schema.parse({ interval: 1, names: [] }), { interval: 1, names: [] });
			assert.isFalse(schema.safeParse({ interval: 2, names: [] }).success);
		});
	});

	describe('App tab', function () {
		describe('Database stats', function () {
			it('should give every table, and the buffer pool', async function () {
				const stats = await getDatabaseStats(server.db);

				assert.includeMembers(
					stats.tables.map((table) => table.name),
					['users', 'armies', 'api_battles', 'settings', '__migration__']
				);
				assert.isAbove(stats.bufferPool.sizeBytes, 0);
				assert.isAbove(stats.bufferPool.readRequests, 0);
			});
		});

		describe('Metric weights', function () {
			async function savedWeights() {
				return (await server.settingsStore.get('metricWeights'))?.value;
			}

			beforeEach(async function () {
				await server.db.deleteFrom('settings').where('name', '=', 'metricWeights').execute();
				await server.army.metrics.init();
			});

			afterAll(async function () {
				await server.db.deleteFrom('settings').where('name', '=', 'metricWeights').execute();
				await server.army.metrics.init();
			});

			it('should start with the defaults', function () {
				assert.deepEqual(server.army.metrics.metricWeights, DEFAULT_METRIC_WEIGHTS);
			});

			it('should only let admins change them', async function () {
				await assert.throwsAsync(() => server.army.metrics.updateMetricWeights(req, { ...DEFAULT_METRIC_WEIGHTS, vote: 10 }));
				assert.isUndefined(await savedWeights());
			});

			it('should apply changes straight away, keeping them after a restart (saving only those that differ from the defaults)', async function () {
				await server.army.metrics.updateMetricWeights(reqAdmin, { ...DEFAULT_METRIC_WEIGHTS, vote: 10 });
				assert.strictEqual(server.army.metrics.metricWeights.vote, 10);
				assert.deepEqual(await savedWeights(), { vote: 10 });

				// As if restarted
				await server.army.metrics.init();
				assert.deepEqual(server.army.metrics.metricWeights, { ...DEFAULT_METRIC_WEIGHTS, vote: 10 });
			});
		});

		describe('Announcement', function () {
			const ANNOUNCEMENT = { message: 'This is an announcement', theme: 'info' } as const;

			function makeVisitorReq(dismissed?: number) {
				const cookies: Record<string, string | undefined> = {
					[ANNOUNCEMENT_DISMISSED_COOKIE]: dismissed === undefined ? undefined : String(dismissed),
				};
				return {
					cookies: {
						get(name: string) {
							return cookies[name];
						},
					},
				} as unknown as RequestEvent;
			}

			beforeEach(async function () {
				await server.db.deleteFrom('settings').where('name', '=', 'announcement').execute();
				await server.announcement.init();
			});

			afterAll(async function () {
				await server.db.deleteFrom('settings').where('name', '=', 'announcement').execute();
				await server.announcement.init();
			});

			it('should start with none', function () {
				assert.isNull(server.announcement.current);
				assert.isNull(server.announcement.getForVisitor(makeVisitorReq()));
			});

			it('should only let admins change it', async function () {
				await assert.throwsAsync(async () => {
					await server.announcement.update(req, ANNOUNCEMENT);
				});
				assert.isNull(server.announcement.current);
			});

			it('should reject invalid ones', async function () {
				await assert.throwsAsync(() => server.announcement.update(reqAdmin, { ...ANNOUNCEMENT, theme: 'party' }));
				await assert.throwsAsync(() => server.announcement.update(reqAdmin, { ...ANNOUNCEMENT, message: 'a'.repeat(ANNOUNCEMENT_MAX_LENGTH + 1) }));
				assert.isNull(server.announcement.current);
			});

			it('should show changes straight away, keeping them after a restart', async function () {
				const saved = await server.announcement.update(reqAdmin, { ...ANNOUNCEMENT, message: `  ${ANNOUNCEMENT.message}\n` });
				assert.deepInclude(saved, { ...ANNOUNCEMENT, updatedBy: USER_ADMIN.username });
				assert.deepEqual(server.announcement.getForVisitor(makeVisitorReq()), saved);

				// As if restarted
				await server.announcement.init();
				assert.deepEqual(server.announcement.current, saved);
			});

			it('should hide it from visitors who dismissed it, until the next one', async function () {
				await server.announcement.update(reqAdmin, ANNOUNCEMENT);
				// Saved times are to the second, so backdate it to tell the next one apart
				const backdated = new Date(server.announcement.current!.updatedAt - 2 * SECOND);
				await server.db.updateTable('settings').set({ updatedTime: backdated }).where('name', '=', 'announcement').execute();
				await server.announcement.init();

				const first = server.announcement.current!;
				assert.strictEqual(first.updatedAt, backdated.getTime());
				assert.isNull(server.announcement.getForVisitor(makeVisitorReq(first.updatedAt)));

				const second = await server.announcement.update(reqAdmin, { ...ANNOUNCEMENT, theme: 'info' });
				assert.deepEqual(server.announcement.getForVisitor(makeVisitorReq(first.updatedAt)), second);
			});

			it('should remove it when saved with an empty message', async function () {
				await server.announcement.update(reqAdmin, ANNOUNCEMENT);
				assert.isNull(await server.announcement.update(reqAdmin, { ...ANNOUNCEMENT, message: '  ' }));
				assert.isNull(server.announcement.getForVisitor(makeVisitorReq()));

				// As if restarted
				await server.announcement.init();
				assert.isNull(server.announcement.current);
			});
		});
	});

	describe('Clash API tab', function () {
		let defaults: EditableCollectorConfig;

		const SETTINGS = ['clashAPI', 'battleCollector'] as const;

		async function getSavedRows() {
			return server.db.selectFrom('settings').where('name', 'in', SETTINGS).selectAll().execute();
		}

		/** The saved config overrides */
		async function getSavedConfig() {
			return (await server.settingsStore.get('battleCollector'))?.value;
		}

		async function deleteSettings() {
			await server.db.deleteFrom('settings').where('name', 'in', SETTINGS).execute();
		}

		/** The editable config, with the given changes */
		function configWith(changes: Partial<EditableCollectorConfig>) {
			return { ...structuredClone(defaults), ...changes };
		}

		beforeAll(async function () {
			defaults = (await server.clashAdmin.getSettings(reqAdmin)).defaults;
		});

		beforeEach(async function () {
			await deleteSettings();
			server.clashAPI.resume();
			Object.assign(server.battleCollector.config, structuredClone(server.battleCollector.defaults));
		});

		afterAll(async function () {
			await deleteSettings();
			await server.db.deleteFrom('api_players').execute();
			await server.db.deleteFrom('api_battles').execute();
			server.clashAPI.resume();
			Object.assign(server.battleCollector.config, structuredClone(server.battleCollector.defaults));
		});

		describe('Permissions', function () {
			it('should only let admins see or change settings', async function () {
				await assert.throwsAsync(async () => {
					await server.clashAdmin.getSettings(req);
				});
				await assert.throwsAsync(async () => {
					await server.clashAdmin.getOverview(req);
				});
				await assert.throwsAsync(async () => {
					await server.clashAdmin.setPaused(req, { paused: true });
				});
				await assert.throwsAsync(async () => {
					await server.clashAdmin.updateConfig(req, configWith({}));
				});
				assert.throws(() => server.clashAdmin.requestDiscovery(req));
				assert.isFalse(server.clashAPI.paused);
				assert.isEmpty(await getSavedRows());
			});
		});

		describe('Pausing', function () {
			it('should pause and resume requests, recording who did it', async function () {
				await server.clashAdmin.setPaused(reqAdmin, { paused: true });
				assert.isTrue(server.clashAPI.paused);
				assert.containSubset(await server.clashAdmin.getSettings(reqAdmin), { paused: true, pausedBy: USER_ADMIN.username, updatedBy: null });

				await server.clashAdmin.setPaused(reqAdmin, { paused: false });
				assert.isFalse(server.clashAPI.paused);
			});

			it('should stay paused after a restart', async function () {
				await server.clashAdmin.setPaused(reqAdmin, { paused: true });

				// As if restarted
				server.clashAPI.resume();
				await server.clashAdmin.init();

				assert.isTrue(server.clashAPI.paused);
			});
		});

		describe('Discovery', function () {
			it('should only run discovery on request while collection is running', function () {
				// Collection is disabled for these tests
				assert.throws(() => {
					server.clashAdmin.requestDiscovery(reqAdmin);
				}, "Collection isn't running");
			});
		});

		describe('Config', function () {
			it('should apply changes straight away, saving only those that differ from the defaults', async function () {
				const changes = { maxProfileChecks: 100, townHallQuotas: { 18: 10, 17: 5 } };
				await server.clashAdmin.updateConfig(reqAdmin, configWith(changes));

				assert.containSubset(server.battleCollector.config, changes);
				assert.deepEqual(await getSavedConfig(), changes);
				assert.containSubset(await server.clashAdmin.getSettings(reqAdmin), { config: changes, defaults: { maxProfileChecks: defaults.maxProfileChecks } });
			});

			it('should keep changes after a restart, and forget them once back to the defaults', async function () {
				await server.clashAdmin.updateConfig(reqAdmin, configWith({ maxProfileChecks: 50 }));

				// As if restarted
				Object.assign(server.battleCollector.config, structuredClone(server.battleCollector.defaults));
				await server.clashAdmin.init();
				assert.equal(server.battleCollector.config.maxProfileChecks, 50);

				await server.clashAdmin.updateConfig(reqAdmin, configWith({}));
				assert.equal(server.battleCollector.config.maxProfileChecks, defaults.maxProfileChecks);
				assert.deepEqual(await getSavedConfig(), {});
			});

			it('should reject invalid config, changing nothing', async function () {
				const invalid = [
					configWith({ maxProfileChecks: -1 }),
					configWith({ townHallQuotas: { 18: 1.5 } }),
					configWith({ townHallQuotas: { 0: 5 } }),
					{ ...configWith({}), pollBatchSize: 10 },
					{ maxProfileChecks: 5 },
				];
				for (const config of invalid) {
					await assert.throwsAsync(() => server.clashAdmin.updateConfig(reqAdmin, config));
				}

				assert.deepEqual((await server.clashAdmin.getSettings(reqAdmin)).config, defaults);
				assert.isEmpty(await getSavedRows());
			});

			it('should skip saved values that are no longer valid on startup', async function () {
				const value = JSON.stringify({ townHallQuotas: { 18: 7 }, maxProfileChecks: -1, maxClans: 7 });
				await server.db.insertInto('settings').values({ name: 'battleCollector', value }).execute();

				await server.clashAdmin.init();

				assert.deepEqual(server.battleCollector.config.townHallQuotas, { 18: 7 });
				assert.equal(server.battleCollector.config.maxProfileChecks, defaults.maxProfileChecks);
				// No longer editable
				assert.equal(server.battleCollector.config.maxClans, server.battleCollector.defaults.maxClans);
			});
		});

		describe('Overview', function () {
			const tiers = { items: [{ id: 105_000_036, name: 'Legend I' }] };

			beforeEach(async function () {
				await server.db.deleteFrom('api_players').execute();
				await server.db.deleteFrom('api_battles').execute();
				await server.db.deleteFrom('api_archetype_scores').execute();
				await server.db.deleteFrom('api_archetypes').where('signature', 'like', 'test:clash-overview:%').execute();
			});

			let attackers = 0;

			async function insertBattle(attackerTh: number, battleAt: Date) {
				await server.db
					.insertInto('api_battles')
					.values({
						attackerTag: `#A${attackers++}`,
						battleAt,
						defenderTag: '#DEFENDER',
						shareCode: 'h0u10x7',
						attackerTh,
						defenderTh: attackerTh,
						battleType: 2,
						stars: 3,
						destruction: 100,
						durationSec: 150,
					})
					.execute();
			}

			it('should give tracked players and battles per town hall, with their quotas', async function () {
				mockFetch(() => {
					return mockResponse(200, tiers);
				});

				// TH19 (and any newer) gets none, rather than taking TH18's
				Object.assign(server.battleCollector.config, { townHallQuotas: { 19: 0, 18: 3, 17: 2 } });
				await server.db
					.insertInto('api_players')
					.values([
						{ tag: '#P1', townHall: 18, leagueTier: 36 },
						{ tag: '#P2', townHall: 18, leagueTier: 35 },
						{ tag: '#P3', townHall: 16, leagueTier: 30 },
					])
					.execute();
				await insertBattle(18, new Date(Date.now() - HOUR));
				await insertBattle(18, new Date(Date.now() - DAY * 8));
				// Outside the window
				await insertBattle(18, new Date(Date.now() - DAY * 31));

				// As if the last listing run counted one of them
				const { insertId } = await server.db
					.insertInto('api_archetypes')
					.values({ signature: 'test:clash-overview:a', townHall: 18 })
					.executeTakeFirstOrThrow();
				await server.db
					.insertInto('api_archetype_scores')
					.values({
						archetypeId: Number(insertId),
						townHall: 18,
						rank: null,
						score: 0.5,
						battles: 1,
						threeStars: 1,
						sameThBattles: 1,
						sameThThreeStars: 1,
						players: 1,
						avgDestruction: 100,
						avgDurationSec: 150,
						scoredAt: new Date(),
					})
					.execute();

				const { townHalls } = await server.clashAdmin.getOverview(reqAdmin);

				assert.deepEqual(townHalls, [
					{
						townHall: 18,
						quota: 3,
						tracked: 2,
						battles7d: 1,
						windowBattles: 2,
						countedBattles: 1,
						tiers: [
							{ tier: 36, name: 'Legend I', players: 1 },
							{ tier: 35, name: 'Tier 35', players: 1 },
						],
					},
					{ townHall: 17, quota: 2, tracked: 0, battles7d: 0, windowBattles: 0, countedBattles: 0, tiers: [] },
					// Past the quotas, but still tracked (until trimmed)
					{ townHall: 16, quota: 0, tracked: 1, battles7d: 0, windowBattles: 0, countedBattles: 0, tiers: [{ tier: 30, name: 'Tier 30', players: 1 }] },
				]);
			});

			it('should flag the newest town hall while it has no quota of its own, as it takes the next newest', async function () {
				mockFetch(() => {
					return mockResponse(200, tiers);
				});

				// As if the newest town hall was just released
				const newest = Math.max(...server.gameData.index.townHalls.levels);
				Object.assign(server.battleCollector.config, { townHallQuotas: { [newest - 1]: 2, [newest - 2]: 1 } });
				const overview = await server.clashAdmin.getOverview(reqAdmin);
				assert.deepEqual(overview.newTownHall, { townHall: newest, quotaFrom: newest - 1 });
				assert.deepEqual(
					overview.townHalls.map((row) => [row.townHall, row.quota]),
					[
						[newest, 2],
						[newest - 1, 2],
						[newest - 2, 1],
					]
				);

				Object.assign(server.battleCollector.config, { townHallQuotas: { [newest]: 3, [newest - 1]: 2 } });
				assert.isNull((await server.clashAdmin.getOverview(reqAdmin)).newTownHall);
			});

			it('should give battles per day for the last 14 days, including days without any', async function () {
				mockFetch(() => {
					return mockResponse(200, tiers);
				});

				const today = Math.floor(Date.now() / DAY) * DAY;
				await insertBattle(18, new Date(today + 1000));
				await insertBattle(18, new Date(today - DAY + 1000));
				await insertBattle(18, new Date(today - DAY + 2000));
				// Too old to show
				await insertBattle(18, new Date(today - DAY * 14));

				const { battlesPerDay } = await server.clashAdmin.getOverview(reqAdmin);

				assert.lengthOf(battlesPerDay, 14);
				assert.deepEqual(battlesPerDay.at(-1), { day: today, battles: 1, attackers: 1 });
				assert.deepEqual(battlesPerDay.at(-2), { day: today - DAY, battles: 2, attackers: 2 });
				assert.deepEqual(battlesPerDay[0], { day: today - DAY * 13, battles: 0, attackers: 0 });
			});

			it('should give battle partitions', async function () {
				mockFetch(() => {
					return mockResponse(200, tiers);
				});

				const overview = await server.clashAdmin.getOverview(reqAdmin);

				assert.equal(overview.partitions.at(-1)?.name, 'pmax');
				assert.equal(overview.pmaxRows, 0);
			});

			it('should not read tier names while paused', async function () {
				const calls = mockFetch(() => {
					return mockResponse(200, tiers);
				});

				server.clashAPI.pause();

				const { townHalls } = await server.clashAdmin.getOverview(reqAdmin);

				assert.lengthOf(calls, 0);
				assert.isArray(townHalls);
			});
		});
	});

	describe('Live Meta tab', function () {
		let battleIndex = 0;
		let legendId: number;
		let electroId: number;
		let unknownTierId: number;

		async function createArchetype(name: string) {
			const { insertId } = await server.db
				.insertInto('api_archetypes')
				.values({ signature: `test:admin:${name}`, townHall: 18 })
				.executeTakeFirstOrThrow();
			return Number(insertId);
		}

		/** Battles by different players, all 3 stars */
		async function addBattles(archetypeId: number, battles: number, options: { leagueTier: number | null; defenderTh?: number; shareCode?: string }) {
			const rows = Array.from({ length: battles }, (_, i) => {
				battleIndex++;
				return {
					attackerTag: `#ADMIN${battleIndex}`,
					battleAt: new Date(Date.now() - HOUR - i * 1000),
					defenderTag: '#DEFENDER',
					shareCode: options.shareCode ?? ARMY,
					troopHousing: analyseShareCode(options.shareCode ?? ARMY, 18, server.gameData).troopHousing,
					archetypeId,
					attackerTh: 18,
					defenderTh: options.defenderTh ?? 18,
					leagueTier: options.leagueTier,
					battleType: options.leagueTier === 36 ? 2 : 1,
					stars: 3,
					destruction: 100,
					durationSec: 120,
				};
			});
			await server.db.insertInto('api_battles').values(rows).execute();
		}

		function configWith(changes: Partial<LiveMetaConfig>): LiveMetaConfig {
			return { ...structuredClone(DEFAULT_API_ARMY_CONFIG), ...changes };
		}

		function editableWith(changes: Partial<EditableLiveMetaConfig>): EditableLiveMetaConfig {
			const { maxBattlesPerPlayer: _, ...editable } = configWith({});
			return { ...editable, ...changes };
		}

		async function savedConfig() {
			return (await server.settingsStore.get('liveMeta'))?.value;
		}

		async function cleanUp() {
			await server.db.deleteFrom('settings').where('name', '=', 'liveMeta').execute();
			await server.db.deleteFrom('api_archetype_scores').execute();
			await server.db.deleteFrom('api_battles').execute();
			await server.db.deleteFrom('api_archetypes').execute();
			await server.db.deleteFrom('army_units').execute();
			await server.db.deleteFrom('armies').execute();
			// Other tests' players would decide the outage guard
			await server.db.deleteFrom('api_players').execute();
		}

		beforeAll(async function () {
			await cleanUp();

			// Eligible with any floor, only up to Legend III (34), and only without a floor
			legendId = await createArchetype('legend');
			electroId = await createArchetype('electro');
			unknownTierId = await createArchetype('unknown');
			await addBattles(legendId, 10, { leagueTier: 36 });
			await addBattles(electroId, 10, { leagueTier: 34 });
			await addBattles(unknownTierId, 10, { leagueTier: null });
			// Never eligible, as none of its battles deploy nearly every troop (no Healers)
			await addBattles(await createArchetype('part-deployed'), 10, { leagueTier: 36, shareCode: ARMY.replace('u3x12-5x7-', 'u3x12-') });
			// Never counted
			await addBattles(legendId, 5, { leagueTier: 36, defenderTh: 17 });
		});

		beforeEach(async function () {
			// Tier names are read from the API (the names don't matter here)
			mockFetch(() => {
				return mockResponse(200, { items: [] });
			});
			await server.db.deleteFrom('settings').where('name', '=', 'liveMeta').execute();
			server.liveMeta.config = configWith({
				minNearFullTroopBattles: 10,
				minPlayers: 10,
				// Legend I, whatever the default, so the archetypes above only differ by which floors they're eligible with
				proTierFloors: { ...DEFAULT_API_ARMY_CONFIG.proTierFloors, 18: 36 },
			});
		});

		afterAll(async function () {
			await cleanUp();
			server.liveMeta.config = structuredClone(DEFAULT_API_ARMY_CONFIG);
		});

		it('should only let admins see or change anything', async function () {
			await assert.throwsAsync(() => server.liveMetaAdmin.getOverview(req));
			await assert.throwsAsync(() => server.liveMetaAdmin.runListing(req));
			await assert.throwsAsync(() => server.liveMetaAdmin.updateConfig(req, editableWith({ maxListSize: 50 })));
			await assert.throwsAsync(() => server.liveMetaAdmin.setCustomName(req, { armyId: 1, customName: 'Name' }));
			assert.isUndefined(await savedConfig());
		});

		describe('Diagnostics', function () {
			it('should flag the newest town hall while it has no tier floor', async function () {
				assert.isNull((await server.liveMetaAdmin.getOverview(reqAdmin)).newTownHall);

				// As if the newest town hall was just released
				const newest = Math.max(...server.gameData.index.townHalls.levels);
				server.liveMeta.config = { ...structuredClone(DEFAULT_API_ARMY_CONFIG), proTierFloors: { [newest - 1]: 31 } };
				try {
					assert.strictEqual((await server.liveMetaAdmin.getOverview(reqAdmin)).newTownHall, newest);
				} finally {
					server.liveMeta.config = structuredClone(DEFAULT_API_ARMY_CONFIG);
				}
			});

			it('should show battles by tier, hitting down and eligible archetypes per floor', async function () {
				const { townHalls } = await server.liveMetaAdmin.getOverview(reqAdmin);
				const th18 = townHalls.find((row) => row.townHall === 18)!;

				assert.strictEqual(th18.floor, 36);
				assert.deepEqual(
					th18.tiers.map((row) => [row.tier, row.battles]),
					[
						[36, 20],
						[34, 10],
						[null, 10],
					]
				);
				assert.closeTo(th18.hittingDown, 5 / 45, 1e-9);
				assert.strictEqual(th18.eligible, 1, 'with the current floor');
				assert.deepEqual(th18.eligibleByFloor, [
					{ floor: null, eligible: 3 },
					{ floor: 33, eligible: 2 },
					{ floor: 34, eligible: 2 },
					{ floor: 35, eligible: 1 },
					{ floor: 36, eligible: 1 },
				]);
			});

			it('should show listing counts and the last run, once listed', async function () {
				const run = await server.liveMetaAdmin.runListing(reqAdmin);
				assert.deepEqual(run.listed, [legendId]);

				const overview = await server.liveMetaAdmin.getOverview(reqAdmin);
				const th18 = overview.townHalls.find((row) => row.townHall === 18)!;
				// The part-deployed archetype's battles count, but it's never listed
				assert.include(th18, { listed: 1, atRisk: 0, retired: 0, listedCoverage: 0.5 });
				assert.strictEqual(overview.lastRun?.at, run.at);
			});
		});

		describe('Config', function () {
			it('should apply changes straight away, saving only those that differ from the defaults', async function () {
				await server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({ maxListSize: 40, proTierFloors: { 18: 35, 17: 33 } }));
				assert.deepEqual(await savedConfig(), { maxListSize: 40, proTierFloors: { 18: 35, 17: 33 } });
				assert.include(server.liveMeta.config, { maxListSize: 40 });
				assert.strictEqual(server.liveMeta.config.proTierFloors[18], 35);

				await server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({}));
				assert.deepEqual(await savedConfig(), {});
			});

			it('should keep changes after a restart', async function () {
				await server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({ minPlayers: 50 }));
				// As if restarted
				server.liveMeta.config = structuredClone(DEFAULT_API_ARMY_CONFIG);
				await server.liveMetaAdmin.init();
				assert.strictEqual(server.liveMeta.config.minPlayers, 50);
				assert.strictEqual(server.liveMeta.config.minStatPlayers, DEFAULT_API_ARMY_CONFIG.minStatPlayers);
			});

			it('should wait for a listing run in progress before applying changes', async function () {
				let runFinished = false;
				const run = server.liveMeta.runListing().then(() => {
					runFinished = true;
				});

				await server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({ minPlayers: 50 }));

				assert.isTrue(runFinished, 'the run used the old config throughout');
				assert.strictEqual(server.liveMeta.config.minPlayers, 50);
				await run;
			});

			it('should reject invalid config, changing nothing', async function () {
				const before = structuredClone(server.liveMeta.config);
				await assert.throwsAsync(() => server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({ maxListSize: 0 })));
				await assert.throwsAsync(() => server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({ windowDays: 0 })));
				await assert.throwsAsync(() => server.liveMetaAdmin.updateConfig(reqAdmin, editableWith({ proTierFloors: { '07': 35 } })));
				await assert.throwsAsync(() => server.liveMetaAdmin.updateConfig(reqAdmin, { ...editableWith({}), unknown: 1 }));
				await assert.throwsAsync(() => server.liveMetaAdmin.updateConfig(reqAdmin, { ...editableWith({}), maxBattlesPerPlayer: 5 }));
				assert.deepEqual(server.liveMeta.config, before);
				assert.isUndefined(await savedConfig());
			});
		});

		describe('Custom names', function () {
			it('should rename an API army straight away, and go back to the generated name when cleared', async function () {
				const { armyId } = await server.db.selectFrom('api_archetypes').where('id', '=', legendId).select('armyId').executeTakeFirstOrThrow();
				const name = async () => (await server.db.selectFrom('armies').where('id', '=', armyId!).select('name').executeTakeFirstOrThrow()).name;
				const generated = await name();

				await server.liveMetaAdmin.setCustomName(reqAdmin, { armyId, customName: '  Lavaloon  ' });
				assert.strictEqual(await name(), 'Lavaloon');

				await server.liveMetaAdmin.setCustomName(reqAdmin, { armyId, customName: null });
				assert.strictEqual(await name(), generated);
			});

			it("should wait for a listing run in progress before renaming, keeping when the army's troops were refreshed", async function () {
				const { armyId } = await server.db.selectFrom('api_archetypes').where('id', '=', legendId).select('armyId').executeTakeFirstOrThrow();
				const refreshedAt = new Date(Math.floor(Date.now() / 1000) * 1000 - DAY * 2);
				await server.db.updateTable('armies').where('id', '=', armyId!).set({ updatedTime: refreshedAt }).execute();

				let runFinished = false;
				const run = server.liveMeta.runListing().then(() => {
					runFinished = true;
				});

				await server.liveMetaAdmin.setCustomName(reqAdmin, { armyId, customName: 'Lavaloon' });
				assert.isTrue(runFinished);
				await run;
				const army = await server.db.selectFrom('armies').where('id', '=', armyId!).select('name').executeTakeFirstOrThrow();
				assert.strictEqual(army.name, 'Lavaloon');

				// The run refreshed it (being 2 days old), so make it look due again
				await server.db.updateTable('armies').where('id', '=', armyId!).set({ updatedTime: refreshedAt }).execute();
				await server.liveMetaAdmin.setCustomName(reqAdmin, { armyId, customName: null });
				const after = await server.db.selectFrom('armies').where('id', '=', armyId!).select('updatedTime').executeTakeFirstOrThrow();
				assert.strictEqual(+after.updatedTime!, +refreshedAt);
			});

			it("should reject names for armies that aren't API armies", async function () {
				await assert.throwsAsync(async () => {
					await server.liveMetaAdmin.setCustomName(reqAdmin, { armyId: 999_999, customName: 'Name' });
				}, 'Not an API army');
			});
		});
	});
});

import type { RequestEvent } from '@sveltejs/kit';
import { sql } from 'kysely';
import { ArmyModel, type Army } from '#models/Army.svelte.ts';
import type { ArmyFilters } from '#server/api/ArmyAPI.ts';
import type { Server } from '#server/api/Server.ts';
import {
	DEFAULT_API_ARMY_CONFIG,
	keepRank,
	scoreArchetypes,
	type LiveMetaConfig,
	type ArchetypeAggregateRow,
	type ArchetypeScore,
} from '#server/clash/archetypeScoring.ts';
import { analyseChoices, isNearFullTroopsSQL, recommendBattles } from '#server/clash/armyChoices.ts';
import { LEGEND_I_TIER } from '#server/clash/battles.ts';
import type { Database } from '#server/db.ts';
import { logger, type Logger } from '#server/logger.ts';
import { apiArmyName, parseShareCode, resolveShareCode, type ResolvedShareCode } from '#shared/shareCode.ts';
import { BANNERS, DAY, formatDuration, type UnitPageSegment } from '#shared/utils.ts';
import { validateArmy } from '#shared/validation.ts';

/**
 * What a listing run did (see {@link LiveMetaAPI.runListing}).
 */
export type ListingRun = {
	at: Date;
	durationMs: number;
	/** Archetypes with pro battles in the window */
	scored: number;
	/** Archetype IDs listed */
	listed: number[];
	/** Archetype IDs retired */
	retired: number[];
	/** Listed armies whose troops were refreshed (on top of those just listed) */
	refreshed: number[];
	/** Archetypes whose `armies` row was (re)created */
	created: number[];
	/** Town halls that looked like a collection outage, so nothing was listed or retired there */
	skippedTownHalls: number[];
};

type ArchetypeRow = {
	id: number;
	townHall: number;
	signature: string;
	customName: string | null;
	status: 'candidate' | 'listed' | 'retired';
	armyId: number | null;
};

/**
 * A real battle's army standing in for an archetype.
 *
 * This is that armies recommended choices (see {@link LiveMetaAPI.getRecommendedArmy}).
 */
type RecommendedArmy = {
	/** Validated, at the archetype's town hall */
	model: ArmyModel;
	shareCode: ResolvedShareCode;
};

/**
 * What's shown across the site (e.g. nav), cached as it changes, at most once a run.
 */
export type LiveMetaSummary = {
	/** Town halls with armies on their listing, highest first */
	townHalls: number[];
	/** What armies on listings use, i.e. which unit pages have armies (matching the filters, see `filterArmies`) */
	used: LiveMetaUsed;
	/** Battles collected in the last 7 days */
	battlesThisWeek: number;
};

/**
 * Names of what's used, by unit page (e.g. `troops` for `/meta/troops/{slug}`), in game data order.
 *
 * Troops, spells and sieges in the army camp, and heroes with equipment or a pet, as matched by the filters.
 */
export type LiveMetaUsed = Record<UnitPageSegment, string[]>;

/**
 * Army list filters that apply to API armies (see `filterArmies`).
 *
 * NOTE: they're matched against an API army's troops, i.e. its recommended army, which is what's shown.
 */
export type LiveMetaFilters = Omit<ArmyFilters, 'ids' | 'source' | 'username' | 'hasGuide' | 'tags'>;

type GetListingOptions = LiveMetaFilters & {
	/** @default the config's `maxListSize` */
	limit?: number;
	/** 1-indexed, used with `limit` */
	page?: number;
};

/**
 * What a town hall's armies are compared against (see {@link LiveMetaAPI.getTownHallTotals}).
 */
type TownHallTotals = {
	/** Every counted battle of the town hall */
	battles: number;
	/** Over those battles (0 to 1) */
	threeStarRate: number;
	/** The most battles of any of its ranked armies, null without any */
	mostBattles: number | null;
};

/**
 * A town hall with tracked players, none of them polled within this long, is treated as a collection
 * outage, so a stopped collector (or one failing every request) doesn't slowly retire everything.
 *
 * Players are polled at least daily (see the collector's `idlePollInterval`), and retiring takes `retireDays`, so a day should be enough.
 */
const OUTAGE_AFTER = DAY;

/** Battles tried as a recommended army before giving up, in case they fail validation */
const MAX_RECOMMENDED_ATTEMPTS = 20;

/** Length of `armies.name` (NOTE: generated names can go over the 25 users get) */
const MAX_NAME_LENGTH = 75;

/** Insert archetype scores in batches of this amount */
const SCORE_INSERT_BATCH_SIZE = 500;

/**
 * Live Meta API, dealing with armies made from collected API battles (i.e. `armies.source = 'api'`).
 */
export class LiveMetaAPI {
	public config: LiveMetaConfig;
	/** The last listing run, null until one has finished */
	public lastRun: ListingRun | null = null;
	/** See {@link LiveMetaSummary} (refreshed on startup and after each run) */
	public summary: LiveMetaSummary = { townHalls: [], used: { heroes: [], troops: [], spells: [], sieges: [], equipment: [], pets: [] }, battlesThisWeek: 0 };

	private server: Server;
	private log: Logger;
	/**
	 * Runs are queued one after another, as overlapping runs would race and risk creating an army twice
	 */
	private listingQueue: Promise<unknown> = Promise.resolve();

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:live-meta');
		this.config = structuredClone(DEFAULT_API_ARMY_CONFIG);
	}

	public async init() {
		await this.refreshSummary();
	}

	/**
	 * A page of the listed armies ranked within `maxListSize` and matching the filters, with their {@link Army.listingStats}.
	 *
	 * In rank order for a town hall, or for several (no `townHall` filter) best score first, which mixes town halls by how proven their armies are.
	 *
	 * NOTE: ranks can have gaps, e.g. a top archetype that couldn't be listed (no valid recommended army), or one filtered out.
	 */
	public async getListing(req: RequestEvent, options: GetListingOptions = {}): Promise<{ armies: Army[]; total: number }> {
		const { limit = this.config.maxListSize, page = 1, townHall, ...filters } = options;

		// Start with filters, dropping those that don't apply, so a parsed list query (see `parseArmyListQuery`) can be passed as is
		const matching = this.server.army.filterArmies({ ...filters, hasGuide: undefined, tags: undefined, source: 'api' });
		let listing = this.listingQuery().where('a.id', 'in', matching.select('a.id'));
		if (townHall) {
			listing = listing.where('s.townHall', '=', townHall);
		}
		const count = await listing.select((eb) => eb.fn.countAll<number>().as('total')).executeTakeFirst();
		const total = Number(count?.total ?? 0);

		const ordered = townHall ? listing.orderBy('s.rank') : listing.orderBy('s.score', 'desc').orderBy('s.townHall', 'desc').orderBy('s.rank');
		const rows = await ordered
			.select(['ar.armyId', 's.townHall', 's.rank', 's.battles', 's.threeStars', 's.players', 's.avgDestruction'])
			.limit(limit)
			.offset((page - 1) * limit)
			.execute();
		if (!rows.length) {
			return { armies: [], total };
		}

		const totals = await this.getTownHallTotals(rows.map((row) => row.townHall));

		const ids = rows.map((row) => row.armyId!);
		const { armies } = await this.server.army.getArmies(req, { ids, source: 'api', limit: ids.length });
		const armiesById = new Map(armies.map((army) => [army.id, army]));

		const listed = rows.flatMap((row) => {
			const army = armiesById.get(row.armyId!);
			if (!army) {
				return [];
			}
			const townHall = totals.get(row.townHall);
			const listingStats = {
				rank: row.rank!,
				battles: row.battles,
				threeStarRate: row.threeStars / row.battles,
				townHallThreeStarRate: townHall?.threeStarRate ?? 0,
				avgDestruction: row.avgDestruction,
				legendLeague: this.isLegendLeague(row.townHall),
				players: row.players,
				mostUsed: row.battles === townHall?.mostBattles,
			};
			return [{ ...army, listingStats }];
		});

		return { armies: listed, total };
	}

	/** Whether a town hall's counted battles are all from Legend League (i.e. its tier floor is Legend I) */
	private isLegendLeague(townHall: number) {
		return this.config.proTierFloors[townHall] === LEGEND_I_TIER;
	}

	/**
	 * What each of the given town halls' armies are compared against, from the last listing run's scores.
	 *
	 * NOTE: every archetype with counted battles has a score (ineligible ones too), so the 3-star rate is over every counted battle.
	 */
	private async getTownHallTotals(townHalls: number[]): Promise<Map<number, TownHallTotals>> {
		if (!townHalls.length) {
			return new Map();
		}
		const rows = await this.server.db
			.selectFrom('api_archetype_scores')
			.where('townHall', 'in', [...new Set(townHalls)])
			.groupBy('townHall')
			.select((eb) => [
				'townHall',
				eb.fn.sum<number | string>('battles').as('battles'),
				eb.fn.sum<number | string>('threeStars').as('threeStars'),
				sql<number | null>`MAX(IF(\`rank\` IS NOT NULL, battles, NULL))`.as('mostBattles'),
			])
			.execute();

		// NOTE: SUMs come back as strings
		return new Map(rows.map((row) => [row.townHall, { battles: +row.battles, threeStarRate: +row.threeStars / +row.battles, mostBattles: row.mostBattles }]));
	}

	/**
	 * Every listed API army, for the sitemap (including those ranked outside `maxListSize`, which still have their page).
	 */
	public async getListedArmies() {
		return this.server.db
			.selectFrom('api_archetypes as ar')
			.innerJoin('armies as a', 'a.id', 'ar.armyId')
			.where('ar.status', '=', 'listed')
			.select(['a.id', 'a.townHall', 'a.updatedTime'])
			.orderBy('a.id')
			.execute();
	}

	/**
	 * Scores every archetype, then lists, retires and refreshes armies (per town hall):
	 *   - ranked within `keepRank(maxListSize)`: `lastRankedAt` is updated
	 *   - ranked within `maxListSize` and not listed: listed, creating its `armies` row the first time (or if it was deleted)
	 *   - listed, but not ranked within `keepRank(maxListSize)` for `retireDays`: retired (keeping its `armies` row, for if/when it returns)
	 *   - listed, with enough battles and players to rank, but too few deploying nearly every troop: retired straight away
	 *   - listed armies get their troops refreshed once a day
	 *
	 * Listing and retiring is skipped for town halls that look like a collection outage (see {@link OUTAGE_AFTER}).
	 *
	 * NOTE: waits for any run in progress first.
	 */
	public runListing(now = new Date()): Promise<ListingRun> {
		const run = this.listingQueue.then(() => this.list(now));
		this.listingQueue = run.catch(() => {});
		return run;
	}

	/**
	 * Scores every archetype with "pro" battles in the window (see {@link scoreArchetypes}).
	 */
	public async scoreArchetypes(now = new Date()) {
		const t0 = performance.now();

		const rows = await this.getArchetypeAggregates(this.config, now);
		const scores = scoreArchetypes(rows, this.config);

		const t1 = performance.now();
		const duration = formatDuration(t1 - t0);
		this.log.debug(`Scored archetypes from ${rows.length} aggregate rows in ${duration}`);

		return scores;
	}

	/**
	 * Battle totals per archetype, over the battles that count (see {@link countedBattles}), from totals per player.
	 */
	public async getArchetypeAggregates(config: LiveMetaConfig, now = new Date()): Promise<ArchetypeAggregateRow[]> {
		const { rows } = await sql<Record<keyof ArchetypeAggregateRow, string | number>>`
			SELECT
				g.archetypeId,
				g.townHall,
				g.battles,
				g.threeStars,
				g.sameThBattles,
				g.sameThThreeStars,
				g.destructionSum,
				g.durationSum,
				g.players,
				g.playerThreeStarRateSum,
				g.nearFullTroopBattles
			FROM (
				SELECT
					archetypeId,
					MAX(townHall) AS townHall,
					SUM(battles) AS battles,
					SUM(threeStars) AS threeStars,
					SUM(sameThBattles) AS sameThBattles,
					SUM(sameThThreeStars) AS sameThThreeStars,
					SUM(destructionSum) AS destructionSum,
					SUM(durationSum) AS durationSum,
					COUNT(*) AS players,
					-- As a double, as dividing integers gives a decimal with only 4 places
					SUM(CAST(threeStars AS DOUBLE) / battles) AS playerThreeStarRateSum,
					SUM(nearFullTroopBattles) AS nearFullTroopBattles
				FROM (
					SELECT
						archetypeId,
						attackerTag,
						-- The same for every battle of an archetype (it's part of the signature), so no join is needed for it
						MAX(attackerTh) AS townHall,
						COUNT(*) AS battles,
						SUM(stars = 3) AS threeStars,
						SUM(defenderTh = attackerTh) AS sameThBattles,
						SUM(defenderTh = attackerTh AND stars = 3) AS sameThThreeStars,
						SUM(destruction) AS destructionSum,
						SUM(durationSec) AS durationSum,
						-- From troop housing rather than share codes, which would need parsing every battle - see hasNearFullTroops()
						COALESCE(SUM(${isNearFullTroopsSQL(this.server.gameData)}), 0) AS nearFullTroopBattles
					FROM ${countedBattles(config, now)}
					GROUP BY archetypeId, attackerTag
				) p
				GROUP BY archetypeId
			) g
		`.execute(this.server.db);

		// NOTE: SUMs come back as strings
		return rows.map((row) => ({
			archetypeId: +row.archetypeId,
			townHall: +row.townHall,
			battles: +row.battles,
			threeStars: +row.threeStars,
			sameThBattles: +row.sameThBattles,
			sameThThreeStars: +row.sameThThreeStars,
			destructionSum: +row.destructionSum,
			durationSum: +row.durationSum,
			players: +row.players,
			playerThreeStarRateSum: +row.playerThreeStarRateSum,
			nearFullTroopBattles: +row.nearFullTroopBattles,
		}));
	}

	/**
	 * A real battle's army for an archetype, showing its recommended choices (see {@link analyseChoices}).
	 *
	 * I.e. the complete battle (or, with too few, the battle deploying nearly every troop) matching the most picks (see {@link recommendBattles}).
	 *
	 * By computing a real army, functions like being to open in-game work as with
	 * any army, even though this is an grouping of many armies for an archetype.
	 *
	 * @returns Recommended army, or null when no battle gives a valid army (or there are none)
	 */
	public async getRecommendedArmy(score: ArchetypeScore, now = new Date()): Promise<RecommendedArmy | null> {
		const { gameData } = this.server;

		// Newest first, for ties to go to the newest (see `recommendBattles`)
		const { rows } = await sql<{ shareCode: string; stars: number; attackerTag: string }>`
			SELECT
				shareCode,
				stars,
				attackerTag
			FROM ${countedBattles(this.config, now, score.archetypeId)}
			ORDER BY battleAt DESC
		`.execute(this.server.db);

		const battles = rows.flatMap((row) => {
			const parsedCode = parseShareCode(row.shareCode);
			const { army } = resolveShareCode(parsedCode, gameData);
			return army ? [{ ...row, army }] : [];
		});

		const choices = analyseChoices(battles, score.townHall, gameData, this.config);
		const recommended = recommendBattles(battles, choices, score.townHall, gameData);

		for (const { army } of recommended.slice(0, MAX_RECOMMENDED_ATTEMPTS)) {
			try {
				const model = ArmyModel.fromResolvedShareCode(army, gameData);
				model.townHall = score.townHall;

				const data = model.getSaveData();

				// Validated for its troops, the name is set (and can be longer) when saved
				data.name = 'stub';

				return { model: validateArmy(data, gameData), shareCode: army };
			} catch (err) {
				this.log.debug(`Skipping a recommended army for archetype ${score.archetypeId}:`, err);
			}
		}

		if (battles.length) {
			this.log.warn(`No valid recommended army for archetype ${score.archetypeId}`);
		}

		return null;
	}

	private async list(now: Date): Promise<ListingRun> {
		const { maxListSize, retireDays, minPlayers, minNearFullTroopBattles } = this.config;
		const keepWithin = keepRank(maxListSize);
		const { db } = this.server;

		const t0 = performance.now();

		const scores = await this.scoreArchetypes(now);
		const allScores = Array.from(scores.values()).flat();

		await this.saveScores(allScores, now);

		const run: ListingRun = {
			at: now,
			durationMs: 0,
			scored: allScores.length,
			listed: [],
			retired: [],
			refreshed: [],
			created: [],
			skippedTownHalls: [],
		};

		// Always safe (it only ever delays retiring), so not skipped in an outage
		const rankedIds = allScores.filter((score) => score.rank !== null && score.rank <= keepWithin).map((score) => score.archetypeId);
		if (rankedIds.length) {
			await db.updateTable('api_archetypes').where('id', 'in', rankedIds).set({ lastRankedAt: now }).execute();
		}

		// Not really armies, so retired straight away rather than after `retireDays` (which is for armies dropping down the ranks):
		// they have the players to rank, but too few battles deploy nearly every troop (see `minNearFullTroopBattles`)
		const unproven = new Set(
			allScores.filter((score) => score.players >= minPlayers && score.nearFullTroopBattles < minNearFullTroopBattles).map((score) => score.archetypeId)
		);

		const outages = await this.getOutageTownHalls(now);
		const listedTownHalls = await db.selectFrom('api_archetypes').where('status', '=', 'listed').select('townHall').distinct().execute();
		const townHalls = new Set([...scores.keys(), ...listedTownHalls.map((row) => row.townHall)]);
		const townHallsSorted = Array.from(townHalls).toSorted((a, b) => b - a);

		for (const townHall of townHallsSorted) {
			if (outages.has(townHall)) {
				run.skippedTownHalls.push(townHall);
				continue;
			}

			const top = (scores.get(townHall) ?? []).filter((score) => score.rank !== null && score.rank <= maxListSize);
			const archetypes = await this.getArchetypes(top.map((score) => score.archetypeId));

			for (const score of top) {
				const archetype = archetypes.get(score.archetypeId)!;

				// Also listed armies whose row was deleted
				if (archetype.status === 'listed' && archetype.armyId !== null) {
					continue;
				}

				try {
					const recommended = await this.getRecommendedArmy(score, now);
					if (!recommended) {
						continue;
					}

					await db.transaction().execute(async (tx) => {
						await this.saveArmy(tx, archetype, recommended, now, run);

						if (archetype.status !== 'listed') {
							await tx
								.updateTable('api_archetypes')
								.where('id', '=', archetype.id)
								.set((eb) => ({ status: 'listed', statusChangedAt: now, firstListedAt: eb.fn.coalesce('firstListedAt', sql<Date>`${now}`) }))
								.execute();
							run.listed.push(archetype.id);
						}
					});
				} catch (err) {
					this.log.error(`Failed to list archetype ${archetype.id}:`, err);
				}
			}

			const retireBefore = new Date(+now - retireDays * DAY);
			const listed = await db
				.selectFrom('api_archetypes')
				.where('townHall', '=', townHall)
				.where('status', '=', 'listed')
				.select(['id', 'lastRankedAt'])
				.execute();

			const retiringIds = listed.filter((row) => row.lastRankedAt === null || row.lastRankedAt < retireBefore || unproven.has(row.id)).map((row) => row.id);
			if (retiringIds.length) {
				await db.updateTable('api_archetypes').where('id', 'in', retiringIds).set({ status: 'retired', statusChangedAt: now }).execute();
				run.retired.push(...retiringIds);
			}
		}

		await this.refreshListed(allScores, now, run);
		await this.refreshSummary(now);

		const t1 = performance.now();
		run.durationMs = t1 - t0;
		this.lastRun = run;

		const changes = [`${run.listed.length} listed`, `${run.retired.length} retired`, `${run.refreshed.length} refreshed`];
		const skipped = run.skippedTownHalls.length ? `, skipped TH${run.skippedTownHalls.join(', TH')} (collection outage?)` : '';
		const durationFormatted = formatDuration(run.durationMs);

		this.log.info(`Listing run scored ${run.scored} archetypes in ${durationFormatted}: ${changes.join(', ')}${skipped}`);

		return run;
	}

	/**
	 * Armies on listings (see {@link getListing}), as a query to filter and select from.
	 */
	private listingQuery() {
		return this.server.db
			.selectFrom('api_archetype_scores as s')
			.innerJoin('api_archetypes as ar', 'ar.id', 's.archetypeId')
			.innerJoin('armies as a', 'a.id', 'ar.armyId')
			.where('ar.status', '=', 'listed')
			.where('s.rank', '<=', this.config.maxListSize);
	}

	private async refreshSummary(now = new Date()) {
		const townHalls = await this.listingQuery().select('s.townHall').distinct().orderBy('s.townHall', 'desc').execute();
		const weekAgo = new Date(+now - 7 * DAY);
		const battles = await this.server.db
			.selectFrom('api_battles')
			.where('battleAt', '>=', weekAgo)
			.where('battleAt', '<=', now)
			.select((eb) => eb.fn.countAll<number>().as('count'))
			.executeTakeFirst();
		this.summary = { townHalls: townHalls.map((row) => row.townHall), used: await this.getUsed(), battlesThisWeek: Number(battles?.count ?? 0) };
	}

	private async getUsed(): Promise<LiveMetaUsed> {
		const { db, gameData } = this.server;
		const armyIds = this.listingQuery().select('a.id');
		const [units, equipment, pets] = await Promise.all([
			db.selectFrom('army_units').where('armyId', 'in', armyIds).where('home', '=', 'armyCamp').select('unitId').distinct().execute(),
			db
				.selectFrom('army_equipment as ae')
				.innerJoin('equipment as eq', 'eq.id', 'ae.equipmentId')
				.where('ae.armyId', 'in', armyIds)
				.select(['ae.equipmentId', 'eq.hero'])
				.distinct()
				.execute(),
			db.selectFrom('army_pets').where('armyId', 'in', armyIds).select(['petId', 'hero']).distinct().execute(),
		]);

		const unitIds = new Set(units.map((row) => row.unitId));
		const equipmentIds = new Set(equipment.map((row) => row.equipmentId));
		const petIds = new Set(pets.map((row) => row.petId));
		const heroes = new Set([...equipment.map((row) => row.hero), ...pets.map((row) => row.hero)]);
		const usedUnits = (type: keyof typeof gameData.unitsByType) => gameData.unitsByType[type].filter((unit) => unitIds.has(unit.id)).map((unit) => unit.name);
		return {
			heroes: gameData.index.heroes.names.filter((hero) => heroes.has(hero)),
			troops: usedUnits('Troop'),
			spells: usedUnits('Spell'),
			sieges: usedUnits('Siege'),
			equipment: gameData.equipment.filter((eq) => equipmentIds.has(eq.id)).map((eq) => eq.name),
			pets: gameData.pets.filter((pet) => petIds.has(pet.id)).map((pet) => pet.name),
		};
	}

	/**
	 * Refreshes the troops of listed armies not yet refreshed today (UTC), from their current recommended army.
	 *
	 * Armies without one (e.g. no battles in the window) keep their troops.
	 */
	private async refreshListed(scores: ArchetypeScore[], now: Date, run: ListingRun) {
		const startOfDay = new Date(now);
		startOfDay.setUTCHours(0, 0, 0, 0);

		const due = await this.server.db
			.selectFrom('api_archetypes as ar')
			.innerJoin('armies as a', 'a.id', 'ar.armyId')
			.where('ar.status', '=', 'listed')
			.where('a.updatedTime', '<', startOfDay)
			.select(['ar.id'])
			.execute();
		const archetypes = await this.getArchetypes(due.map((row) => row.id));
		const scoresById = new Map(scores.map((score) => [score.archetypeId, score]));

		for (const archetype of archetypes.values()) {
			const score = scoresById.get(archetype.id);

			const recommended = score ? await this.getRecommendedArmy(score, now) : null;
			if (!recommended) {
				continue;
			}

			await this.server.db.transaction().execute(async (tx) => {
				await this.saveArmy(tx, archetype, recommended, now, run);
			});
			run.refreshed.push(archetype.id);
		}
	}

	/**
	 * Creates (if it has none) or updates an archetype's `armies` row, replacing its troops with the recommended army's.
	 */
	private async saveArmy(tx: Database, archetype: ArchetypeRow, recommended: RecommendedArmy, now: Date, run: ListingRun) {
		const generatedName = apiArmyName(recommended.shareCode.units) || `Town Hall ${archetype.townHall} army`;
		const name = (archetype.customName ?? generatedName).slice(0, MAX_NAME_LENGTH);

		let armyId = archetype.armyId;
		if (armyId === null) {
			const result = await tx
				.insertInto('armies')
				.values({
					source: 'api',
					name,
					townHall: archetype.townHall,
					// Deterministic, so a recreated row looks the same
					banner: BANNERS[archetype.id % BANNERS.length],
					createdBy: this.server.systemUserId,
					signature: archetype.signature,
					createdTime: now,
					updatedTime: now,
				})
				.executeTakeFirstOrThrow();
			armyId = Number(result.insertId);
			await tx.updateTable('api_archetypes').where('id', '=', archetype.id).set({ armyId }).execute();
			archetype.armyId = armyId;
			run.created.push(archetype.id);
		} else {
			// `updatedTime` is set explicitly, as it doubles as when the troops were last refreshed (ON UPDATE only fires on changes)
			await tx.updateTable('armies').where('id', '=', armyId).set({ name, updatedTime: now }).execute();
			await tx.deleteFrom('army_units').where('armyId', '=', armyId).execute();
			await tx.deleteFrom('army_equipment').where('armyId', '=', armyId).execute();
			await tx.deleteFrom('army_pets').where('armyId', '=', armyId).execute();
		}

		const armyUnits = recommended.model.allUnits.map((u) => ({ armyId, home: u.home, unitId: u.unitId, amount: u.amount }));
		const armyEquipment = recommended.model.equipment.map((eq) => ({ armyId, equipmentId: eq.equipmentId }));
		const armyPets = recommended.model.pets.map((p) => ({ armyId, petId: p.petId, hero: p.hero }));

		if (armyUnits.length) {
			await tx.insertInto('army_units').values(armyUnits).execute();
		}
		if (armyEquipment.length) {
			await tx.insertInto('army_equipment').values(armyEquipment).execute();
		}
		if (armyPets.length) {
			await tx.insertInto('army_pets').values(armyPets).execute();
		}
	}

	/**
	 * Replaces every score with this run's.
	 */
	private async saveScores(scores: ArchetypeScore[], now: Date) {
		const rows = scores.map((score) => ({
			archetypeId: score.archetypeId,
			townHall: score.townHall,
			rank: score.rank,
			score: score.score,
			battles: score.battles,
			threeStars: score.threeStars,
			sameThBattles: score.sameThBattles,
			sameThThreeStars: score.sameThThreeStars,
			players: score.players,
			avgDestruction: score.avgDestruction,
			avgDurationSec: score.avgDurationSec,
			scoredAt: now,
		}));
		await this.server.db.transaction().execute(async (tx) => {
			// Delete all old scores, we will recompute them below
			await tx.deleteFrom('api_archetype_scores').execute();

			for (let i = 0; i < rows.length; i += SCORE_INSERT_BATCH_SIZE) {
				const batchRows = rows.slice(i, i + SCORE_INSERT_BATCH_SIZE);
				await tx.insertInto('api_archetype_scores').values(batchRows).execute();
			}
		});
	}

	/**
	 * Town halls that look like a collection outage - they have tracked players, but none were polled recently (see {@link OUTAGE_AFTER}).
	 *
	 * By polling rather than battles collected, as recent battles are only collected once their players are polled, which at
	 * low-volume town halls (polled daily) can make the last day look like an outage. A town hall without tracked players
	 * (e.g. a quota of 0) has nothing to collect, so isn't an outage.
	 */
	private async getOutageTownHalls(now: Date) {
		const polledSince = new Date(+now - OUTAGE_AFTER);
		const rows = await this.server.db
			.selectFrom('api_players')
			.where('townHall', 'is not', null)
			.groupBy('townHall')
			// Never polled (NULL), or not recently
			.having((eb) => eb.or([eb(eb.fn.max('lastPolledAt'), 'is', null), eb(eb.fn.max('lastPolledAt'), '<', polledSince)]))
			.select('townHall')
			.$narrowType<{ townHall: number }>()
			.execute();

		return new Set(rows.map((row) => row.townHall));
	}

	private async getArchetypes(ids: number[]) {
		if (!ids.length) {
			return new Map<number, ArchetypeRow>();
		}
		const rows = await this.server.db
			.selectFrom('api_archetypes')
			.where('id', 'in', ids)
			.select(['id', 'townHall', 'signature', 'customName', 'status', 'armyId'])
			.execute();

		return new Map<number, ArchetypeRow>(rows.map((row) => [row.id, row]));
	}
}

/**
 * The battles that count, as a derived table to select from - the window's "pro" battles (see {@link proBattles}),
 * at most `maxBattlesPerPlayer` per player and archetype (their most recent), optionally of one archetype only.
 */
function countedBattles(config: LiveMetaConfig, now: Date, archetypeId?: number) {
	const ofArchetype = archetypeId === undefined ? sql`` : sql`AND archetypeId = ${archetypeId}`;
	return sql`(
		SELECT * FROM (
			SELECT
				*,
				ROW_NUMBER() OVER (
					PARTITION BY archetypeId, attackerTag
					ORDER BY battleAt DESC
				) AS playerBattle
			FROM api_battles
			WHERE ${proBattles(config, now)} ${ofArchetype}
		) ranked
		WHERE playerBattle <= ${config.maxBattlesPerPlayer}
	) counted`;
}

/**
 * Conditions for the window's "pro" battles - those at or above their town hall's tier floor, and not hitting a lower town hall.
 */
function proBattles(config: LiveMetaConfig, now: Date) {
	const windowStart = new Date(+now - config.windowDays * DAY);

	const floors = Object.entries(config.proTierFloors).map(([townHall, floor]) => {
		return sql`WHEN ${+townHall} THEN leagueTier >= ${floor}`;
	});
	// NULL tiers fail the comparison, so they only count at town halls without a floor
	const aboveFloor = floors.length ? sql`CASE attackerTh ${sql.join(floors, sql` `)} ELSE TRUE END` : sql`TRUE`;

	return sql`battleAt >= ${windowStart} AND battleAt <= ${now}
		AND archetypeId IS NOT NULL
		AND defenderTh >= attackerTh
		AND ${aboveFloor}`;
}

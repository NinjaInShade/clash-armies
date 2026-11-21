import { setImmediate } from 'node:timers/promises';
import type { RequestEvent } from '@sveltejs/kit';
import { sql } from 'kysely';
import { ArmyModel, type LiveMetaListingStats, type Army, type LiveMetaArmyStats, type LiveMetaChoice } from '#models/Army.svelte.ts';
import { UnitModel } from '#models/Unit.svelte.ts';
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
import { analyseChoices, isNearFullTroopsSQL, recommendBattles, type ArmyChoice } from '#server/clash/armyChoices.ts';
import { LEGEND_I_TIER } from '#server/clash/battles.ts';
import type { Database } from '#server/db.ts';
import { logger, type Logger } from '#server/logger.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { apiArmyName, parseShareCode, resolveShareCode, type ResolvedShareCode } from '#shared/shareCode.ts';
import { BANNERS, DAY, HOUR, formatDuration, type UnitPageSegment } from '#shared/utils.ts';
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
 * A battle that counts (see {@link countedBattles}), with what army stats and recommended armies need.
 */
type CountedBattle = {
	archetypeId: number;
	shareCode: string;
	stars: number;
	destruction: number;
	durationSec: number;
	attackerTag: string;
	defenderTh: number;
};

/**
 * An archetype's battles with their armies, and its choices (see {@link LiveMetaAPI.analyseArchetype}).
 */
type ArchetypeAnalysis = {
	battles: (CountedBattle & { army: ResolvedShareCode })[];
	choices: ArmyChoice[];
};

/**
 * An archetype with what its army stats need (see {@link LiveMetaAPI.getArmyStats}).
 */
type ArmyStatsArchetype = Pick<ArchetypeRow, 'id' | 'townHall' | 'status'> & { statusChangedAt: Date; firstListedAt: Date | null; rank: number | null };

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
	/** Armies on listings, across every town hall */
	listedArmies: number;
	/** What armies on listings use, i.e. which unit pages have armies (matching the filters, see `filterArmies`) */
	used: LiveMetaUsed;
	/** Battles collected in the last 7 days */
	battlesThisWeek: number;
	/** Players whose battles are collected */
	trackedPlayers: number;
};

/** An army on a listing */
export type ListedArmy = Army & { listingStats: LiveMetaListingStats };

/** A town hall's best listed army, i.e. ranked #1 */
export type TownHallLeader = {
	army: ListedArmy;
	/** See `LiveMetaArmyStats.dailyUsage` */
	dailyUsage: number[];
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

type ListingRow = {
	armyId: number | null;
	townHall: number;
	rank: number | null;
	battles: number;
	threeStars: number;
	sameThBattles: number;
	sameThThreeStars: number;
	players: number;
	avgDestruction: number;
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

/** How long stats of API armies that aren't listed are cached (they're also cleared by every listing run, see {@link LiveMetaAPI.getArmyStats}) */
const ARMY_STATS_TTL = HOUR;

/** Options shown per choice on an army's page, each used in at least {@link MIN_USAGE_SHARE} of its battles */
const MAX_USAGE_ITEMS = 5;
const MIN_USAGE_SHARE = 0.01;

/** Days each point of an army's usage over time covers, enough to even out days with few battles (see {@link rollingShare}) */
const USAGE_ROLLING_DAYS = 7;

/**
 * Battles a town hall needs over those days for usage over time to start (see {@link rollingShare}).
 *
 * The smallest town hall collects ~1,500 a week, so this only leaves out days when collection is starting.
 */
const MIN_USAGE_TOWN_HALL_BATTLES = 500;

const LISTING_COLUMNS = [
	'ar.armyId',
	's.townHall',
	's.rank',
	's.battles',
	's.threeStars',
	's.sameThBattles',
	's.sameThThreeStars',
	's.players',
	's.avgDestruction',
] as const;

/**
 * Live Meta API, dealing with armies made from collected API battles (i.e. `armies.source = 'api'`).
 */
export class LiveMetaAPI {
	/**
	 * The config before any changes while running.
	 */
	public readonly defaults: Readonly<LiveMetaConfig>;
	/**
	 * NOTE: change the config with {@link setConfig}, so a listing run in-progress isn't affected.
	 */
	public config: LiveMetaConfig;
	/** The last listing run, null until one has finished */
	public lastRun: ListingRun | null = null;
	/** See {@link LiveMetaSummary} (refreshed on startup and after each run) */
	public summary: LiveMetaSummary = {
		townHalls: [],
		listedArmies: 0,
		used: { heroes: [], troops: [], spells: [], sieges: [], equipment: [], pets: [] },
		battlesThisWeek: 0,
		trackedPlayers: 0,
	};

	private server: Server;
	private log: Logger;
	/** Stats of listed armies by army ID, computed by every listing run (see {@link updateListedArmies}) */
	private listedArmyStats = new Map<number, LiveMetaArmyStats>();
	/** Stats of other API armies (e.g. retired) by army ID, computed when first viewed (see {@link getArmyStats}) */
	private armyStatsCache = new Map<number, { stats: Promise<LiveMetaArmyStats | null>; at: number }>();
	/**
	 * Runs are queued one after another, as overlapping runs would race and risk creating an army twice
	 */
	private listingQueue: Promise<unknown> = Promise.resolve();

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:live-meta');
		this.defaults = Object.freeze(structuredClone(DEFAULT_API_ARMY_CONFIG));
		this.config = structuredClone(this.defaults);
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
	public async getListing(req: RequestEvent, options: GetListingOptions = {}): Promise<{ armies: ListedArmy[]; total: number }> {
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
			.select(LISTING_COLUMNS)
			.limit(limit)
			.offset((page - 1) * limit)
			.execute();

		return { armies: await this.withListingStats(req, rows), total };
	}

	/**
	 * Each town hall's best listed army (i.e. ranked #1), with their battles per day.
	 *
	 * Highest town hall first.
	 */
	public async getTownHallLeaders(req: RequestEvent): Promise<TownHallLeader[]> {
		const rows = await this.listingQuery().select(LISTING_COLUMNS).orderBy('s.townHall', 'desc').orderBy('s.rank').execute();
		const leaders = rows.filter((row, i) => row.townHall !== rows[i - 1]?.townHall);
		const armies = await this.withListingStats(req, leaders);
		const withStats = armies.map(async (army) => {
			const stats = await this.getArmyStats(army.id);
			return { army, dailyUsage: stats?.dailyUsage ?? [] };
		});
		return Promise.all(withStats);
	}

	/**
	 * The armies of listing rows, in the same order, with their {@link Army.listingStats} attached.
	 */
	private async withListingStats(req: RequestEvent, rows: ListingRow[]): Promise<ListedArmy[]> {
		if (!rows.length) {
			return [];
		}

		const totals = await this.getTownHallTotals(rows.map((row) => row.townHall));

		const ids = rows.map((row) => row.armyId!);
		const { armies } = await this.server.army.getArmies(req, { ids, source: 'api', limit: ids.length });
		const armiesById = new Map(armies.map((army) => [army.id, army]));

		return rows.flatMap((row) => {
			const army = armiesById.get(row.armyId!);
			if (!army) {
				return [];
			}
			const townHall = totals.get(row.townHall);
			const listingStats: LiveMetaListingStats = {
				rank: row.rank!,
				battles: row.battles,
				threeStarRate: row.threeStars / row.battles,
				townHallThreeStarRate: townHall?.threeStarRate ?? 0,
				avgDestruction: row.avgDestruction,
				legendLeague: this.isLegendLeague(row.townHall),
				players: row.players,
				mostUsed: row.battles === townHall?.mostBattles,
				sameTownHallThreeStarRate: this.sameTownHallRate(row),
			};
			return [{ ...army, listingStats }];
		});
	}

	/**
	 * A listed army's 3-star rate against its own town hall only (0 to 1).
	 *
	 * Null when there's nothing to add to its overall rate - every battle was against its own town hall, or too few were to say (as on its page).
	 */
	private sameTownHallRate(row: ListingRow) {
		const againstHigher = row.battles - row.sameThBattles;
		if (againstHigher <= 0 || row.sameThBattles < this.config.minStatBattles) {
			return null;
		}
		return row.sameThThreeStars / row.sameThBattles;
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
	 * Sets (or with null, clears) an API army's name, instead of the default generated one.
	 *
	 * NOTE: waits for any listing run in progress first.
	 *
	 * @throws if it isn't an API army
	 */
	public setCustomName(armyId: number, customName: string | null): Promise<void> {
		const renamed = this.listingQueue.then(() => {
			return this.rename(armyId, customName);
		});
		this.listingQueue = renamed.catch(() => {});
		return renamed;
	}

	private async rename(armyId: number, customName: string | null) {
		const archetype = await this.server.db.selectFrom('api_archetypes').where('armyId', '=', armyId).select(['id', 'townHall']).executeTakeFirst();
		if (!archetype) {
			throw new Error('Not an API army');
		}

		let name = customName;
		if (name === null) {
			// Compute the default generated name
			const rows = await this.server.db
				.selectFrom('army_units')
				.where('armyId', '=', armyId)
				.where('home', '=', 'armyCamp')
				.select(['unitId', 'amount'])
				.execute();
			const units = rows.flatMap((row) => {
				const info = this.server.gameData.units.find((unit) => unit.id === row.unitId);
				if (!info) {
					return [];
				}
				const housingSpace = UnitModel.getHousingSpace(info, 'armyCamp', archetype.townHall, this.server.gameData);
				return [{ info, amount: row.amount, housingSpace }];
			});
			name = generatedName(units, archetype.townHall, this.server.gameData);
		}

		await this.server.db.transaction().execute(async (tx) => {
			await tx.updateTable('api_archetypes').where('id', '=', archetype.id).set({ customName }).execute();
			await tx
				.updateTable('armies')
				.where('id', '=', armyId)
				// `updatedTime` is kept, as it doubles as when the troops were last refreshed (see `updateListedArmies`)
				.set({ name: name.slice(0, MAX_NAME_LENGTH), updatedTime: sql`updatedTime` })
				.execute();
		});
	}

	/**
	 * Changes the config, once any in-progress listing run in progress has finished.
	 *
	 * Listings change on the next run.
	 */
	public setConfig(config: LiveMetaConfig): Promise<void> {
		const applied = this.listingQueue.then(() => {
			this.config = config;
			// Army stats depend on the config
			this.armyStatsCache.clear();
		});
		this.listingQueue = applied.catch(() => {});
		return applied;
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
		const battles = await this.getCountedBattles([score.archetypeId], now);
		const analysis = this.analyseArchetype(score.townHall, battles.get(score.archetypeId) ?? []);
		return this.pickRecommendedArmy(score.archetypeId, score.townHall, analysis);
	}

	/**
	 * Stats of an API army's battles for its page, from its archetype's battles that count (see {@link countedBattles}).
	 *
	 * Computing them parses every battle's share code, which is slow for popular armies, so listed armies' are computed
	 * by every listing run (see {@link updateListedArmies}). Others' (e.g. retired) are computed when first viewed,
	 * and cached until the next listing run (or {@link ARMY_STATS_TTL}).
	 *
	 * @returns null if it isn't an API army
	 */
	public async getArmyStats(armyId: number, now = new Date()): Promise<LiveMetaArmyStats | null> {
		const listed = this.listedArmyStats.get(armyId);
		if (listed) {
			return listed;
		}

		const cached = this.armyStatsCache.get(armyId);
		if (cached && now.getTime() - cached.at < ARMY_STATS_TTL) {
			return cached.stats;
		}

		// Cached while in progress, so views at the same time compute them once
		const stats = this.computeArmyStats(armyId, now);
		const entry = { stats, at: +now };
		this.armyStatsCache.set(armyId, entry);
		stats.catch(() => {
			if (this.armyStatsCache.get(armyId) === entry) {
				this.armyStatsCache.delete(armyId);
			}
		});
		return stats;
	}

	private async computeArmyStats(armyId: number, now: Date): Promise<LiveMetaArmyStats | null> {
		const archetype = await this.armyStatsArchetypes().where('ar.armyId', '=', armyId).executeTakeFirst();
		if (!archetype) {
			return null;
		}
		const [battlesByArchetype, usageByArchetype, totals] = await Promise.all([
			this.getCountedBattles([archetype.id], now),
			this.getDailyUsage([archetype], now),
			this.getTownHallTotals([archetype.townHall]),
		]);
		const battles = battlesByArchetype.get(archetype.id) ?? [];
		const analysis = this.analyseArchetype(archetype.townHall, battles);
		return this.buildArmyStats(archetype, battles, analysis, usageByArchetype.get(archetype.id) ?? [], totals.get(archetype.townHall));
	}

	/**
	 * Archetypes with what their army stats need (see {@link buildArmyStats}).
	 */
	private armyStatsArchetypes() {
		return this.server.db
			.selectFrom('api_archetypes as ar')
			.leftJoin('api_archetype_scores as s', 's.archetypeId', 'ar.id')
			.select(['ar.id', 'ar.townHall', 'ar.status', 'ar.statusChangedAt', 'ar.firstListedAt', 's.rank']);
	}

	/**
	 * The battles that count (see {@link countedBattles}) of each of the given archetypes, newest first.
	 *
	 * NOTE: in one query, as one per archetype was several times slower (most read much of the window anyway).
	 */
	private async getCountedBattles(archetypeIds: number[], now: Date) {
		const byArchetype = new Map<number, CountedBattle[]>(archetypeIds.map((id) => [id, []]));
		if (!archetypeIds.length) {
			return byArchetype;
		}

		const { rows } = await sql<CountedBattle>`
			SELECT
				archetypeId,
				shareCode,
				stars,
				destruction,
				durationSec,
				attackerTag,
				defenderTh
			FROM ${countedBattles(this.config, now, archetypeIds)}
			ORDER BY archetypeId, battleAt DESC
		`.execute(this.server.db);

		for (const row of rows) {
			byArchetype.get(row.archetypeId)?.push(row);
		}
		return byArchetype;
	}

	/**
	 * Each given archetype's share of its town hall's battles for every day of the window ending a day ago (fewer, or none, while its town hall has few battles), oldest first.
	 * Each day's share is over the {@link USAGE_ROLLING_DAYS} days up to it (see {@link rollingShare}).
	 *
	 * A share rather than its battles per day, as those follow how many battles were collected that day (e.g. players
	 * tracked, or an outage) far more than how much the army is used.
	 *
	 * Over every battle that would count before `maxBattlesPerPlayer`, as the cap keeps each player's most recent, so older days would look
	 * emptier than they were. And ending a day ago, as the latest day is never complete (players are polled up to a day apart).
	 */
	private async getDailyUsage(archetypes: { id: number; townHall: number }[], now: Date) {
		const usage = new Map<number, number[]>();
		if (!archetypes.length) {
			return usage;
		}

		// With the days before the window that its first days' shares are over
		const days = this.config.windowDays + USAGE_ROLLING_DAYS - 1;
		const end = new Date(+now - DAY);
		const start = +end - days * DAY;
		const townHalls = [...new Set(archetypes.map((archetype) => archetype.townHall))];
		const { rows } = await sql<{ townHall: number; archetypeId: number; day: number | string; battles: number | string }>`
			SELECT
				attackerTh AS townHall,
				archetypeId,
				FLOOR((UNIX_TIMESTAMP(battleAt) - ${start / 1000}) / 86400) AS day,
				COUNT(*) AS battles
			FROM api_battles
			WHERE ${proBattles({ ...this.config, windowDays: days }, end)}
				AND attackerTh IN (${sql.join(townHalls)})
			GROUP BY attackerTh, archetypeId, day
		`.execute(this.server.db);

		const emptyDays = () => Array.from({ length: days }, () => 0);
		const byArchetype = new Map<number, number[]>();
		const byTownHall = new Map<number, number[]>();
		for (const row of rows) {
			// NOTE: FLOOR and COUNT can come back as strings
			const day = +row.day;
			if (day >= 0 && day < days) {
				byArchetype.getOrInsertComputed(row.archetypeId, emptyDays)[day] += +row.battles;
				byTownHall.getOrInsertComputed(row.townHall, emptyDays)[day] += +row.battles;
			}
		}

		for (const { id, townHall } of archetypes) {
			const townHallDays = byTownHall.get(townHall) ?? emptyDays();
			usage.set(id, rollingShare(byArchetype.get(id) ?? emptyDays(), townHallDays, USAGE_ROLLING_DAYS, MIN_USAGE_TOWN_HALL_BATTLES));
		}
		return usage;
	}

	/**
	 * An archetype's battles with their armies parsed, and its choices (see {@link analyseChoices}), as both its stats and recommended army need.
	 */
	private analyseArchetype(townHall: number, battles: CountedBattle[]): ArchetypeAnalysis {
		const { gameData } = this.server;
		const resolved = battles.flatMap((battle) => {
			const { army } = resolveShareCode(parseShareCode(battle.shareCode), gameData, townHall);
			return army ? [{ ...battle, army }] : [];
		});
		return { battles: resolved, choices: analyseChoices(resolved, townHall, gameData, this.config) };
	}

	/**
	 * See {@link getRecommendedArmy}.
	 */
	private pickRecommendedArmy(archetypeId: number, townHall: number, { battles, choices }: ArchetypeAnalysis): RecommendedArmy | null {
		const { gameData } = this.server;

		// Battles are newest first, for ties to go to the newest (see `recommendBattles`)
		const recommended = recommendBattles(battles, choices, townHall, gameData);

		for (const { army } of recommended.slice(0, MAX_RECOMMENDED_ATTEMPTS)) {
			try {
				const model = ArmyModel.fromResolvedShareCode(army, gameData);
				model.townHall = townHall;

				const data = model.getSaveData();

				// Validated for its troops, the name is set (and can be longer) when saved
				data.name = 'stub';

				return { model: validateArmy(data, gameData), shareCode: army };
			} catch (err) {
				this.log.debug(`Skipping a recommended army for archetype ${archetypeId}:`, err);
			}
		}

		if (battles.length) {
			this.log.warn(`No valid recommended army for archetype ${archetypeId}`);
		}

		return null;
	}

	/**
	 * See {@link getArmyStats}.
	 */
	private buildArmyStats(
		archetype: ArmyStatsArchetype,
		battles: CountedBattle[],
		{ choices }: ArchetypeAnalysis,
		dailyUsage: number[],
		townHallTotals: TownHallTotals | undefined
	): LiveMetaArmyStats {
		const { windowDays, maxListSize, minStatBattles, maxBattlesPerPlayer } = this.config;

		const players = new Set<string>();
		const sameTownHall = { battles: 0, threeStars: 0 };
		let threeStars = 0;
		let stars = 0;
		let destruction = 0;
		let duration = 0;
		for (const battle of battles) {
			players.add(battle.attackerTag);
			threeStars += battle.stars === 3 ? 1 : 0;
			// Counted battles are never against a lower town hall, so the rest are against higher ones
			if (battle.defenderTh === archetype.townHall) {
				sameTownHall.battles++;
				sameTownHall.threeStars += battle.stars === 3 ? 1 : 0;
			}
			stars += battle.stars;
			destruction += battle.destruction;
			duration += battle.durationSec;
		}

		const shownChoices = choices
			.filter((choice) => isChoiceShown(choice, battles.length, this.config))
			.map((choice): LiveMetaChoice => {
				// Only the most used few, but always with the pick (which may be less used, if it does better)
				const shown = choice.options.filter((option) => option.battles >= choice.battles * MIN_USAGE_SHARE).slice(0, MAX_USAGE_ITEMS);
				const pick = choice.options.find((option) => option.key === choice.pick);
				const options = pick && !shown.includes(pick) ? [...shown, pick] : shown;
				return { ...choice, options };
			});

		const total = battles.length;
		return {
			townHall: archetype.townHall,
			status: archetype.status,
			statusChangedAt: archetype.statusChangedAt,
			firstListedAt: archetype.firstListedAt,
			rank: archetype.rank ?? null,
			maxListSize,
			windowDays,
			minStatBattles,
			maxBattlesPerPlayer,
			battles: total,
			threeStars,
			townHallThreeStarRate: townHallTotals?.threeStarRate ?? null,
			// The totals are as of the last listing run, so an army with battles since could go over
			usage: townHallTotals ? Math.min(1, total / townHallTotals.battles) : null,
			legendLeague: this.isLegendLeague(archetype.townHall),
			sameTownHall,
			players: players.size,
			avgStars: total ? stars / total : 0,
			avgDestruction: total ? destruction / total : 0,
			avgDurationSec: total ? duration / total : 0,
			dailyUsage,
			choices: shownChoices,
		};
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

		await this.updateListedArmies(now, run);
		await this.refreshSummary(now);
		this.armyStatsCache.clear();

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
		const weekAgo = new Date(+now - 7 * DAY);
		const [listed, battles, players, used] = await Promise.all([
			this.listingQuery()
				.groupBy('s.townHall')
				.select((eb) => ['s.townHall', eb.fn.countAll<number>().as('count')])
				.orderBy('s.townHall', 'desc')
				.execute(),
			this.server.db
				.selectFrom('api_battles')
				.where('battleAt', '>=', weekAgo)
				.where('battleAt', '<=', now)
				.select((eb) => eb.fn.countAll<number>().as('count'))
				.executeTakeFirst(),
			this.server.db
				.selectFrom('api_players')
				.select((eb) => eb.fn.countAll<number>().as('count'))
				.executeTakeFirst(),
			this.getUsed(),
		]);
		this.summary = {
			townHalls: listed.map((row) => row.townHall),
			listedArmies: listed.reduce((total, row) => total + Number(row.count), 0),
			used,
			battlesThisWeek: Number(battles?.count ?? 0),
			trackedPlayers: Number(players?.count ?? 0),
		};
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
	 * Computes every listed army's page stats (see {@link getArmyStats}), replacing the last run's, and refreshes the troops
	 * of those not yet refreshed today (UTC) from their current recommended army (those without one keep their troops).
	 *
	 * Both in one pass over the listed archetypes' battles, as both need every battle's share code parsing and the archetype's choices.
	 */
	private async updateListedArmies(now: Date, run: ListingRun) {
		const t0 = performance.now();

		const startOfDay = new Date(now);
		startOfDay.setUTCHours(0, 0, 0, 0);

		const archetypes = await this.armyStatsArchetypes()
			.innerJoin('armies as a', 'a.id', 'ar.armyId')
			.where('ar.status', '=', 'listed')
			.select(['ar.signature', 'ar.customName', 'ar.armyId', 'a.updatedTime'])
			.$narrowType<{ armyId: number }>()
			.execute();
		const archetypeIds = archetypes.map((archetype) => archetype.id);
		const [battlesByArchetype, usageByArchetype, totals] = await Promise.all([
			this.getCountedBattles(archetypeIds, now),
			this.getDailyUsage(archetypes, now),
			this.getTownHallTotals(archetypes.map((archetype) => archetype.townHall)),
		]);

		const stats = new Map<number, LiveMetaArmyStats>();
		for (const archetype of archetypes) {
			// Give other requests some breathing room
			await setImmediate();

			const battles = battlesByArchetype.get(archetype.id) ?? [];
			// Done with, so it can be freed as the pass goes
			battlesByArchetype.delete(archetype.id);

			const analysis = this.analyseArchetype(archetype.townHall, battles);
			const dailyUsage = usageByArchetype.get(archetype.id) ?? [];
			stats.set(archetype.armyId, this.buildArmyStats(archetype, battles, analysis, dailyUsage, totals.get(archetype.townHall)));

			const due = archetype.updatedTime !== null && archetype.updatedTime < startOfDay;
			if (!due) {
				continue;
			}
			try {
				const recommended = this.pickRecommendedArmy(archetype.id, archetype.townHall, analysis);
				if (!recommended) {
					continue;
				}
				await this.server.db.transaction().execute(async (tx) => {
					await this.saveArmy(tx, archetype, recommended, now, run);
				});
				run.refreshed.push(archetype.id);
			} catch (err) {
				this.log.error(`Failed to refresh archetype ${archetype.id}:`, err);
			}
		}
		this.listedArmyStats = stats;

		const duration = formatDuration(performance.now() - t0);
		this.log.info(`Computed stats of ${stats.size} listed armies (refreshing ${run.refreshed.length}) in ${duration}`);
	}

	/**
	 * Creates (if it has none) or updates an archetype's `armies` row, replacing its troops with the recommended army's.
	 */
	private async saveArmy(tx: Database, archetype: ArchetypeRow, recommended: RecommendedArmy, now: Date, run: ListingRun) {
		const name = (archetype.customName ?? generatedName(recommended.shareCode.units, archetype.townHall, this.server.gameData)).slice(0, MAX_NAME_LENGTH);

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
 * Whether a choice is shown on an army's page:
 * - it has at least `minStatBattles` battles
 * - if it's a hero's (equipment or pet), the hero is used in at least {@link MIN_USAGE_SHARE} of the army's battles
 *   - Otherwise, a hero swapped in by a few players gets its own choices, while the hero set options (which leave out rarely used ones) don't show it.
 */
export function isChoiceShown(choice: Pick<ArmyChoice, 'key' | 'battles'>, armyBattles: number, config: Pick<LiveMetaConfig, 'minStatBattles'>) {
	const isHeroChoice = choice.key.startsWith('equipment:') || choice.key.startsWith('pet:');
	return choice.battles >= config.minStatBattles && (!isHeroChoice || choice.battles >= armyBattles * MIN_USAGE_SHARE);
}

/**
 * `part`'s share of `whole` (0 to 1) for each day, each over the `days` days up to and including it.
 *
 * Over several days so that days with few battles don't swing it, e.g. 3 of 10 one day, then 30 of 60 the next.
 *
 * Starts at the first day `whole` has at least `minWhole` over its days (so it can be shorter than them, or empty), as a share
 * of very little says nothing, e.g. the first days battles are collected for a town hall. After that, a day's share is 0 when `whole` has nothing over its days.
 *
 * @param part per day, oldest first
 * @param whole per day, oldest first (the same days as `part`)
 */
export function rollingShare(part: number[], whole: number[], days: number, minWhole = 0): number[] {
	const shares: number[] = [];
	let partSum = 0;
	let wholeSum = 0;
	for (let day = 0; day < part.length; day++) {
		partSum += part[day] - (part[day - days] ?? 0);
		wholeSum += whole[day] - (whole[day - days] ?? 0);
		const started = shares.length > 0 || wholeSum >= minWhole;
		if (day >= days - 1 && started) {
			shares.push(wholeSum > 0 ? partSum / wholeSum : 0);
		}
	}
	return shares;
}

/**
 * An API army's default name.
 */
function generatedName(units: ResolvedShareCode['units'], townHall: number, gameData: StaticGameData) {
	const troopCapacity = gameData.index.townHalls.byLevel(townHall)?.troopCapacity ?? 0;
	return apiArmyName(units, troopCapacity) || `Town Hall ${townHall} army`;
}

/**
 * The battles that count, as a derived table to select from - the window's "pro" battles (see {@link proBattles}),
 * at most `maxBattlesPerPlayer` per player and archetype (their most recent), optionally of some archetypes only.
 */
export function countedBattles(config: LiveMetaConfig, now: Date, archetypeIds?: number[]) {
	const ofArchetype = archetypeIds === undefined ? sql`` : sql`AND archetypeId IN (${archetypeIds.length ? sql.join(archetypeIds) : sql`NULL`})`;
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
export function proBattles(config: LiveMetaConfig, now: Date) {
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

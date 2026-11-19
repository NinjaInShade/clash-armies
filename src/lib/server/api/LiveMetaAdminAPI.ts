import type { RequestEvent } from '@sveltejs/kit';
import { sql } from 'kysely';
import z from 'zod';
import { proBattles, type ListingRun } from '#server/api/LiveMetaAPI.ts';
import type { Server } from '#server/api/Server.ts';
import { scoreArchetypes, type ArchetypeAggregateRow, type LiveMetaConfig } from '#server/clash/archetypeScoring.ts';
import { isNearFullTroops } from '#server/clash/armyChoices.ts';
import { logger, type Logger } from '#server/logger.ts';
import { configSchema, overridesOf, parseOverrides } from '#server/settingsStore.ts';
import { DAY } from '#shared/utils.ts';

/**
 * Floors compared in the diagnostics.
 */
const FLOOR_OPTIONS = [null, 33, 34, 35, 36] as const;

/**
 * Overview data for the admin panel's live meta tab.
 */
export type LiveMetaOverview = {
	settings: {
		config: LiveMetaConfig;
		defaults: LiveMetaConfig;
		/** When the config was last changed (null if never) */
		updatedAt: number | null;
		/** Who last changed the config (null if never, or if their account is gone) */
		updatedBy: string | null;
	};
	/** The last listing run since starting (null if there hasn't been one) */
	lastRun: (Omit<ListingRun, 'at'> & { at: number }) | null;
	/** Whether listing runs every hour (it only does with an API token, like collection) */
	hourly: boolean;
	/**
	 * The newest town hall, when it has no tier floor (e.g. just released).
	 *
	 * Null once it has one. Floors were set for the town hall that was newest then, so they're all worth reviewing.
	 */
	newTownHall: number | null;
	/** Every town hall with battles in the window, newest first */
	townHalls: TownHallDiagnostics[];
};

export type TownHallDiagnostics = {
	townHall: number;
	/** The current floor (null if there's none) */
	floor: number | null;
	/** Battles in the window that aren't hitting down, by attacker's league tier (highest first, unknown last), to pick a floor */
	tiers: { tier: number | null; name: string; battles: number }[];
	/** Share of battles in the window hitting a lower town hall (never counted) */
	hittingDown: number;
	/** Archetypes eligible to rank with the current floors (see `scoreArchetypes`), as of the last listing run */
	eligible: number;
	/** Archetypes eligible to rank with each possible floor (see {@link FLOOR_OPTIONS}), as of the last listing run */
	eligibleByFloor: { floor: number | null; eligible: number }[];
	/** Share of counted battles in the current scores that are of armies on the listing */
	listedCoverage: number;
	/** Listed and ranked within `maxListSize` */
	listed: number;
	/** Listed, but ranked outside `maxListSize` (retired after `retireDays` without ranking within `keepRank(maxListSize)`) */
	atRisk: number;
	retired: number;
};

/** Archetypes eligible to rank per town hall (see {@link LiveMetaAdminAPI.getEligibility}) */
type Eligibility = {
	byFloor: Map<number | null, Map<number, number>>;
	current: Map<number, number>;
};

type BattleRow = {
	archetypeId: number;
	attackerTag: string;
	attackerTh: number;
	leagueTier: number | null;
	troopHousing: number | null;
	stars: number;
	destruction: number;
	durationSec: number;
};

const editableFieldSchemas = {
	windowDays: intSchema(1, 90),
	proTierFloors: z.record(z.string().regex(/^[1-9]\d?$/, 'Must be a town hall level'), intSchema(0, 36)),
	minNearFullTroopBattles: intSchema(0, 100_000),
	minPlayers: intSchema(1, 10_000),
	minChoiceShare: z.number().min(0, 'Must be from 0 to 1').max(1, 'Must be from 0 to 1'),
	minStatBattles: intSchema(1, 100_000),
	minStatPlayers: intSchema(1, 10_000),
	maxListSize: intSchema(1, 200),
	retireDays: intSchema(1, 90),
} satisfies Partial<Record<keyof LiveMetaConfig, z.ZodType>>;

/** The live meta config that can be changed from the admin panel */
export type EditableLiveMetaConfig = Pick<LiveMetaConfig, keyof typeof editableFieldSchemas>;

const customNameSchema = z.object({
	armyId: z.number().int().positive(),
	/** Null clears it, going back to the generated name */
	customName: z.string().trim().min(2).max(75).nullable(),
});

/**
 * Admin diagnostics and controls for live meta functionality.
 */
export class LiveMetaAdminAPI {
	private server: Server;
	private log: Logger;

	/**
	 * See {@link getEligibility}, which is slow (it reads every battle in the window), so
	 * it's kept until the config changes or listing runs again (it barely changes in between).
	 */
	private eligibilityCache: { key: string; eligibility: Promise<Eligibility> } | null = null;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:live-meta-admin');
	}

	/**
	 * Applies the saved settings.
	 */
	public async init() {
		const saved = await this.server.settingsStore.get('liveMeta');

		const overrides = parseOverrides(saved?.value, editableFieldSchemas, 'live meta config');
		Object.assign(this.server.liveMeta.config, overrides);
		const changed = Object.keys(overrides);
		if (changed.length) {
			this.log.info(`Differing Live meta config: ${changed.join(', ')}`);
		}
	}

	/**
	 * Everything the admin panel shows.
	 */
	public async getOverview(req: RequestEvent): Promise<LiveMetaOverview> {
		req.locals.requireRoles('admin');

		const lastRun = this.server.liveMeta.lastRun;
		const saved = await this.server.settingsStore.get('liveMeta');

		return {
			settings: {
				config: structuredClone(this.server.liveMeta.config),
				defaults: structuredClone(this.server.liveMeta.defaults),
				updatedAt: saved ? +saved.updatedTime : null,
				updatedBy: saved?.updatedBy ?? null,
			},
			lastRun: lastRun && { ...lastRun, at: +lastRun.at },
			hourly: this.server.clashAPI.hasToken,
			newTownHall: this.getNewTownHall(),
			townHalls: await this.getTownHalls(),
		};
	}

	private getNewTownHall() {
		const newest = Math.max(...this.server.gameData.townHalls.map((townHall) => townHall.level));
		return this.server.liveMeta.config.proTierFloors[newest] === undefined ? newest : null;
	}

	/**
	 * Runs listing now (e.g. after changing the config), rather than waiting for the hour.
	 */
	public async runListing(req: RequestEvent) {
		req.locals.requireRoles('admin');

		const run = await this.server.liveMeta.runListing();
		return { ...run, at: +run.at };
	}

	/**
	 * Changes the config.
	 *
	 *  Listings change on the next run (see {@link runListing}).
	 */
	public async updateConfig(req: RequestEvent, data: unknown) {
		const user = req.locals.requireRoles('admin');

		const defaults = pickEditable(this.server.liveMeta.defaults);
		const config = configSchema(editableFieldSchemas, defaults).parse(data);

		// Don't save values equal to the defaults, so later default changes apply
		const overrides = overridesOf(config, defaults);
		await this.server.settingsStore.set('liveMeta', overrides, user.id);

		await this.server.liveMeta.setConfig(structuredClone({ ...this.server.liveMeta.config, ...config }));

		const changed = Object.keys(overrides);
		this.log.info(`Live meta config updated (changed from defaults: ${changed.length ? changed.join(', ') : 'none'})`);
	}

	/**
	 * Sets or clears an API army's custom name (see `LiveMetaAPI.setCustomName`).
	 */
	public async setCustomName(req: RequestEvent, data: unknown) {
		req.locals.requireRoles('admin');

		const { armyId, customName } = customNameSchema.parse(data);
		await this.server.liveMeta.setCustomName(armyId, customName);
	}

	/**
	 * Diagnostics per town hall (see {@link TownHallDiagnostics}), over the current window.
	 */
	private async getTownHalls(): Promise<TownHallDiagnostics[]> {
		const { db, liveMeta, clashAdmin } = this.server;
		const { config } = liveMeta;

		const now = new Date();
		const windowStart = new Date(now.getTime() - config.windowDays * DAY);

		const [battles, eligibility, scores, statuses, tierNames] = await Promise.all([
			db
				.selectFrom('api_battles')
				.where('battleAt', '>=', windowStart)
				.where('battleAt', '<=', now)
				.where('archetypeId', 'is not', null)
				.select((eb) => ['attackerTh', 'leagueTier', eb.fn.countAll<number>().as('battles'), eb.fn.sum<number>(sql`defenderTh < attackerTh`).as('hittingDown')])
				.groupBy(['attackerTh', 'leagueTier'])
				.execute(),
			this.getCachedEligibility(config, now),
			db
				.selectFrom('api_archetype_scores')
				.select((eb) => [
					'townHall',
					eb.fn.sum<number>('battles').as('battles'),
					eb.fn.sum<number>(sql`IF(\`rank\` <= ${config.maxListSize}, battles, 0)`).as('listedBattles'),
				])
				.groupBy('townHall')
				.execute(),
			db
				.selectFrom('api_archetypes as ar')
				.leftJoin('api_archetype_scores as s', 's.archetypeId', 'ar.id')
				.where('ar.status', 'in', ['listed', 'retired'])
				.select((eb) => [
					'ar.townHall',
					eb.fn.sum<number>(sql`ar.status = 'listed' AND s.\`rank\` <= ${config.maxListSize}`).as('listed'),
					eb.fn.sum<number>(sql`ar.status = 'listed' AND (s.\`rank\` IS NULL OR s.\`rank\` > ${config.maxListSize})`).as('atRisk'),
					eb.fn.sum<number>(sql`ar.status = 'retired'`).as('retired'),
				])
				.groupBy('ar.townHall')
				.execute(),
			clashAdmin.getTierNames(),
		]);

		const townHalls = new Set(battles.map((row) => row.attackerTh));
		return Array.from(townHalls)
			.toSorted((a, b) => b - a)
			.map((townHall) => {
				const rows = battles.filter((row) => row.attackerTh === townHall);
				const total = rows.reduce((sum, row) => sum + Number(row.battles), 0);
				const hittingDown = rows.reduce((sum, row) => sum + Number(row.hittingDown), 0);
				const score = scores.find((row) => row.townHall === townHall);
				const status = statuses.find((row) => row.townHall === townHall);
				return {
					townHall,
					floor: config.proTierFloors[townHall] ?? null,
					tiers: rows
						.map((row) => ({
							tier: row.leagueTier,
							name: row.leagueTier === null ? 'Unknown' : (tierNames.get(row.leagueTier) ?? `Tier ${row.leagueTier}`),
							battles: Number(row.battles) - Number(row.hittingDown),
						}))
						.filter((row) => row.battles > 0)
						.toSorted((a, b) => (b.tier ?? -1) - (a.tier ?? -1)),
					hittingDown: total ? hittingDown / total : 0,
					eligible: eligibility.current.get(townHall) ?? 0,
					eligibleByFloor: FLOOR_OPTIONS.map((floor) => ({ floor, eligible: eligibility.byFloor.get(floor)?.get(townHall) ?? 0 })),
					listedCoverage: Number(score?.battles ?? 0) ? Number(score!.listedBattles) / Number(score!.battles) : 0,
					listed: Number(status?.listed ?? 0),
					atRisk: Number(status?.atRisk ?? 0),
					retired: Number(status?.retired ?? 0),
				};
			});
	}

	private getCachedEligibility(config: LiveMetaConfig, now: Date) {
		const key = JSON.stringify([config, this.server.liveMeta.lastRun?.at]);
		if (this.eligibilityCache?.key !== key) {
			const eligibility = this.getEligibility(config, now);
			const cache = { key, eligibility };
			this.eligibilityCache = cache;
			// Not kept if it failed, so the next overview tries again
			eligibility.catch(() => {
				if (this.eligibilityCache === cache) {
					this.eligibilityCache = null;
				}
			});
		}
		return this.eligibilityCache!.eligibility;
	}

	/**
	 * Archetypes eligible to rank per town hall, with the current floors, and with each of {@link FLOOR_OPTIONS} applied to every town hall.
	 *
	 * Ranked as listing runs do (see `scoreArchetypes`), from the window's battles without a floor, which every floor's are among.
	 */
	private async getEligibility(config: LiveMetaConfig, now: Date): Promise<Eligibility> {
		const { db, gameData } = this.server;
		const { rows } = await sql<BattleRow>`
			SELECT
			    archetypeId,
				attackerTag,
				attackerTh,
				leagueTier,
				troopHousing,
				stars,
				destruction,
				durationSec
			FROM api_battles
			WHERE ${proBattles({ ...config, proTierFloors: {} }, now)}
			ORDER BY battleAt DESC
		`.execute(db);

		const battles = rows.map((row) => {
			const thData = gameData.index.townHalls.byLevel(row.attackerTh);
			return { ...row, nearFull: !!thData && row.troopHousing !== null && isNearFullTroops(row.troopHousing, thData) };
		});

		const eligible = (counts: (battle: BattleRow) => boolean) => {
			const ranked = scoreArchetypes(aggregate(battles.filter(counts), config.maxBattlesPerPlayer), config);
			return new Map(Array.from(ranked, ([townHall, scores]) => [townHall, scores.filter((score) => score.rank !== null).length]));
		};
		const aboveFloor = (battle: BattleRow, floor: number | undefined) => {
			return floor === undefined || (battle.leagueTier !== null && battle.leagueTier >= floor);
		};

		const byFloor = new Map(FLOOR_OPTIONS.map((floor) => [floor, eligible((battle) => aboveFloor(battle, floor ?? undefined))] as const));
		const current = eligible((battle) => aboveFloor(battle, config.proTierFloors[battle.attackerTh]));

		return { byFloor, current };
	}
}

/**
 * Battle totals per archetype (see `LiveMetaAPI.getArchetypeAggregates`), of battles sorted newest first,
 * counting each player's most recent `maxBattlesPerPlayer` per archetype.
 */
function aggregate(battles: (BattleRow & { nearFull: boolean })[], maxBattlesPerPlayer: number): ArchetypeAggregateRow[] {
	const rows = new Map<number, ArchetypeAggregateRow & { byPlayer: Map<string, { battles: number; threeStars: number }> }>();
	for (const battle of battles) {
		const row = rows.getOrInsert(battle.archetypeId, {
			archetypeId: battle.archetypeId,
			townHall: battle.attackerTh,
			battles: 0,
			threeStars: 0,
			destructionSum: 0,
			durationSum: 0,
			players: 0,
			playerThreeStarRateSum: 0,
			nearFullTroopBattles: 0,
			byPlayer: new Map(),
		});
		const player = row.byPlayer.getOrInsert(battle.attackerTag, { battles: 0, threeStars: 0 });
		if (player.battles >= maxBattlesPerPlayer) {
			continue;
		}
		player.battles++;
		player.threeStars += battle.stars === 3 ? 1 : 0;
		row.battles++;
		row.threeStars += battle.stars === 3 ? 1 : 0;
		row.destructionSum += battle.destruction;
		row.durationSum += battle.durationSec;
		row.nearFullTroopBattles += battle.nearFull ? 1 : 0;
	}
	return Array.from(rows.values(), ({ byPlayer, ...row }) => ({
		...row,
		players: byPlayer.size,
		playerThreeStarRateSum: byPlayer.values().reduce((sum, player) => sum + player.threeStars / player.battles, 0),
	}));
}

function pickEditable(config: LiveMetaConfig): EditableLiveMetaConfig {
	const editable = Object.fromEntries(Object.keys(editableFieldSchemas).map((key) => [key, config[key as keyof LiveMetaConfig]]));
	return editable as EditableLiveMetaConfig;
}

function intSchema(min: number, max: number) {
	const message = `Must be a whole number from ${min} to ${max}`;
	return z.number().int(message).min(min, message).max(max, message);
}

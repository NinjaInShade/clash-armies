import type { RequestEvent } from '@sveltejs/kit';
import { sql } from 'kysely';
import z from 'zod';
import type { Server } from '#server/api/Server.ts';
import type { BattleCollectorConfig, CollectorActivity, PollingStatus } from '#server/clash/BattleCollector.ts';
import { getPartitions } from '#server/clash/battlePartitions.ts';
import type { DiscoverySummary } from '#server/clash/PlayerDiscovery.ts';
import { logger, type Logger } from '#server/logger.ts';
import { configSchema, overridesOf, parseOverrides } from '#server/settingsStore.ts';
import type { UnknownId } from '#shared/shareCode.ts';
import { DAY, WEEK, townHallQuota } from '#shared/utils.ts';

/** Days of battles shown on the admin panel */
const BATTLE_DAYS = 14;

const EDITABLE_KEYS = ['townHallQuotas', 'maxProfileChecks'] as const satisfies (keyof BattleCollectorConfig)[];

/**
 * The collector config that can be changed from the admin panel.
 *
 * Only what's most useful to tune while running.
 */
export type EditableCollectorConfig = Pick<BattleCollectorConfig, (typeof EDITABLE_KEYS)[number]>;

/**
 * Clash API settings, as shown in the admin panel.
 */
export type ClashSettings = {
	/** Whether every Clash API request is paused */
	paused: boolean;
	/** When paused was last changed (null if never) */
	pausedTime: Date | null;
	/** Who last paused or resumed requests (null if never, or if their account is gone) */
	pausedBy: string | null;
	/** Current values */
	config: EditableCollectorConfig;
	/** Values without any changes */
	defaults: EditableCollectorConfig;
	/** When the config was last changed (null if never) */
	updatedTime: Date | null;
	/** Who last changed the config (null if never, or if their account is gone) */
	updatedBy: string | null;
};

/**
 * Overview data for the admin panel's Clash API tab.
 */
export type ClashOverview = {
	settings: Omit<ClashSettings, 'pausedTime' | 'updatedTime'> & { pausedAt: number | null; updatedAt: number | null };
	/** Whether an API token is set, without which nothing runs */
	hasToken: boolean;
	collector: {
		enabled: boolean;
		running: boolean;
		activity: CollectorActivity;
		nextDiscoveryAt: number | null;
		lastDiscovery: (Omit<DiscoverySummary, 'at'> & { at: number }) | null;
		/** Counts since starting */
		totals: { players: number; battles: number; untracked: number; failures: number; since: number };
		unknownIds: UnknownId[];
	};
	/** Requests since starting */
	requests: {
		since: number;
		sent: number;
		retries: number;
		failures: { status: number; count: number }[];
		lastFailure: { at: number; message: string } | null;
	};
	polling: PollingStatus;
	/**
	 * The newest town hall, when it has no quota of its own (e.g. just released), so takes the next newest's.
	 *
	 * Null once it has one. Its quota, and those below it, are worth reviewing.
	 */
	newTownHall: { townHall: number; quotaFrom: number } | null;
	/** Days of battles the live meta considers (see `LiveMetaConfig.windowDays`) */
	windowDays: number;
	/** Every town hall with a quota or tracked players, newest first */
	townHalls: {
		townHall: number;
		quota: number;
		tracked: number;
		/** Battles by attackers at this town hall in the last 7 days */
		battles7d: number;
		/** Battles by attackers at this town hall in the Live Meta's window, i.e. what it's storing */
		windowBattles: number;
		/**
		 * Of those, the battles that count (e.g. within the per-player cap, at or above the tier floor, not hitting down), as of the last listing run.
		 *
		 * A low share means more players there mostly add storage.
		 */
		countedBattles: number;
		/** Tracked players by tier, highest first */
		tiers: { tier: number | null; name: string; players: number }[];
	}[];
	/** The last 14 days, oldest first, including today so far */
	battlesPerDay: { day: number; battles: number; attackers: number }[];
	/** Battles without an archetype (unknown IDs, see `reparseUnknownBattles`) */
	unknownBattles: number;
	/** `api_battles` partitions, in order, with estimated rows */
	partitions: { name: string; rows: number; end: number | null }[];
	/** Exact rows in `pmax` (should be 0, see `maintainBattlePartitions`) */
	pmaxRows: number;
};

/**
 * Limits to keep changes sensible, so a typo can't e.g. stop polling or flood the API.
 */
const editableFieldSchemas = {
	townHallQuotas: z.record(z.string().regex(/^[1-9]\d?$/, 'Must be a town hall level'), countSchema(3_000)),
	maxProfileChecks: countSchema(3_000),
} satisfies Record<keyof EditableCollectorConfig, z.ZodType>;

const pausedSchema = z.object({ paused: z.boolean() });

/**
 * Admin diagnostics and controls for everything using the Clash of Clans API.
 */
export class ClashAdminAPI {
	private server: Server;
	private log: Logger;

	/** League tier names by tier */
	private tierNames?: Map<number, string>;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:clash-admin');
	}

	/**
	 * Applies the saved settings
	 */
	public async init() {
		const [clashAPI, collector] = await Promise.all([this.server.settingsStore.get('clashAPI'), this.server.settingsStore.get('battleCollector')]);

		if (pausedSchema.safeParse(clashAPI?.value).data?.paused) {
			this.log.info('Pausing clash API requests');
			this.server.clashAPI.pause();
		}

		const overrides = parseOverrides(collector?.value, editableFieldSchemas, 'battle collector config');
		Object.assign(this.server.battleCollector.config, overrides);
		const changed = Object.keys(overrides);
		if (changed.length) {
			this.log.info(`Differing battle collector config: ${changed.join(', ')}`);
		}
	}

	/**
	 * The current settings.
	 */
	public async getSettings(req: RequestEvent): Promise<ClashSettings> {
		req.locals.requireRoles('admin');

		const [clashAPI, collector] = await Promise.all([this.server.settingsStore.get('clashAPI'), this.server.settingsStore.get('battleCollector')]);

		return {
			paused: this.server.clashAPI.paused,
			pausedTime: clashAPI?.updatedTime ?? null,
			pausedBy: clashAPI?.updatedBy ?? null,
			config: pickEditable(this.server.battleCollector.config),
			defaults: pickEditable(this.server.battleCollector.defaults),
			updatedTime: collector?.updatedTime ?? null,
			updatedBy: collector?.updatedBy ?? null,
		};
	}

	/**
	 * Pauses or resumes every Clash API request.
	 */
	public async setPaused(req: RequestEvent, data: unknown) {
		const user = req.locals.requireRoles('admin');

		const { paused } = pausedSchema.parse(data);

		await this.server.settingsStore.set('clashAPI', { paused }, user.id);

		if (paused) {
			this.server.clashAPI.pause();
		} else {
			this.server.clashAPI.resume();
		}
		// So it notices straight away, rather than after its current wait
		this.server.battleCollector.wake();

		this.log.info(`Clash API requests ${paused ? 'paused' : 'resumed'}`);
	}

	/**
	 * Runs player discovery now (e.g. after raising a quota), rather than waiting for its next run.
	 *
	 * Runs in the collection loop (see `BattleCollector.requestDiscovery`), so returns straight away.
	 */
	public requestDiscovery(req: RequestEvent) {
		req.locals.requireRoles('admin');

		const { battleCollector, clashAPI } = this.server;

		if (!battleCollector.status.running) {
			throw new Error("Collection isn't running");
		}
		if (clashAPI.paused) {
			throw new Error('Clash API requests are paused');
		}
		if (battleCollector.status.activity === 'discovering') {
			throw new Error('Discovery is already running');
		}

		battleCollector.requestDiscovery();
		this.log.info('Player discovery requested');
	}

	/**
	 * Changes the collector's config.
	 */
	public async updateConfig(req: RequestEvent, data: unknown) {
		const user = req.locals.requireRoles('admin');

		const defaults = pickEditable(this.server.battleCollector.defaults);
		const config = configSchema(editableFieldSchemas, defaults).parse(data);

		// Don't save values equal to the defaults, so later default changes apply
		const overrides = overridesOf(config, defaults);
		await this.server.settingsStore.set('battleCollector', overrides, user.id);

		// Invalidate config immediately
		Object.assign(this.server.battleCollector.config, config);
		this.server.battleCollector.wake();

		const changed = Object.keys(overrides);
		this.log.info(`Battle collector config updated (changed from defaults: ${changed.length ? changed.join(', ') : 'none'})`);
	}

	/**
	 * Everything the admin panel shows.
	 */
	public async getOverview(req: RequestEvent): Promise<ClashOverview> {
		req.locals.requireRoles('admin');

		const settings = await this.getSettings(req);
		const collector = this.server.battleCollector.status;
		const requests = this.server.clashAPI.stats;

		const [polling, townHalls, battlesPerDay, unknownBattles, partitions] = await Promise.all([
			this.server.battleCollector.getPollingStatus(),
			this.getTownHalls(),
			this.getBattlesPerDay(),
			this.getUnknownBattles(),
			this.getPartitionStats(),
		]);

		const { pausedTime, updatedTime, ...rest } = settings;
		return {
			settings: { ...rest, pausedAt: toTime(pausedTime), updatedAt: toTime(updatedTime) },
			hasToken: this.server.clashAPI.hasToken,
			collector: {
				...collector,
				nextDiscoveryAt: toTime(collector.nextDiscoveryAt),
				lastDiscovery: collector.lastDiscovery && { ...collector.lastDiscovery, at: +collector.lastDiscovery.at },
				totals: { ...collector.totals, since: +collector.totals.since },
			},
			requests: {
				...requests,
				since: +requests.since,
				failures: Object.entries(requests.failures).map(([status, count]) => ({ status: Number(status), count })),
				lastFailure: requests.lastFailure && { ...requests.lastFailure, at: +requests.lastFailure.at },
			},
			polling,
			newTownHall: this.getNewTownHall(),
			windowDays: this.server.liveMeta.config.windowDays,
			townHalls,
			battlesPerDay,
			unknownBattles,
			...partitions,
		};
	}

	private async getTownHalls(): Promise<ClashOverview['townHalls']> {
		const { db, gameData, battleCollector, liveMeta } = this.server;
		const now = Date.now();
		const weekStart = new Date(now - WEEK);
		const windowStart = new Date(now - liveMeta.config.windowDays * DAY);
		const [players, battles, counted, tierNames] = await Promise.all([
			db
				.selectFrom('api_players')
				.select((eb) => ['townHall', 'leagueTier', eb.fn.countAll<number>().as('players')])
				.groupBy(['townHall', 'leagueTier'])
				.execute(),
			db
				.selectFrom('api_battles')
				.where('battleAt', '>', weekStart < windowStart ? weekStart : windowStart)
				.select((eb) => [
					'attackerTh',
					eb.fn.sum<number>(sql`battleAt > ${weekStart}`).as('week'),
					eb.fn.sum<number>(sql`battleAt > ${windowStart}`).as('window'),
				])
				.groupBy('attackerTh')
				.execute(),
			db
				.selectFrom('api_archetype_scores')
				.select((eb) => ['townHall', eb.fn.sum<number>('battles').as('battles')])
				.groupBy('townHall')
				.execute(),
			this.getTierNames(),
		]);

		const quota = (townHall: number) => {
			return townHallQuota(battleCollector.config.townHallQuotas, townHall);
		};

		const levels = new Set<number>();
		for (const level of gameData.townHalls.map((townHall) => townHall.level)) {
			if (quota(level) > 0) {
				levels.add(level);
			}
		}
		for (const row of players) {
			if (row.townHall !== null) {
				levels.add(row.townHall);
			}
		}

		return Array.from(levels)
			.toSorted((a, b) => b - a)
			.map((townHall) => {
				const rows = players.filter((row) => row.townHall === townHall).toSorted((a, b) => (b.leagueTier ?? -1) - (a.leagueTier ?? -1));
				const battleRow = battles.find((row) => row.attackerTh === townHall);
				return {
					townHall,
					quota: quota(townHall),
					tracked: rows.reduce((sum, row) => sum + Number(row.players), 0),
					battles7d: Number(battleRow?.week ?? 0),
					windowBattles: Number(battleRow?.window ?? 0),
					countedBattles: Number(counted.find((row) => row.townHall === townHall)?.battles ?? 0),
					tiers: rows.map((row) => ({
						tier: row.leagueTier,
						name: row.leagueTier === null ? 'Unknown' : (tierNames.get(row.leagueTier) ?? `Tier ${row.leagueTier}`),
						players: Number(row.players),
					})),
				};
			});
	}

	private getNewTownHall(): ClashOverview['newTownHall'] {
		const quotas = this.server.battleCollector.config.townHallQuotas;
		const newest = Math.max(...this.server.gameData.townHalls.map((townHall) => townHall.level));
		if (quotas[newest] !== undefined) {
			return null;
		}
		const quotaFrom = Math.max(...Object.keys(quotas).map(Number));
		return Number.isFinite(quotaFrom) ? { townHall: newest, quotaFrom } : null;
	}

	private async getBattlesPerDay(): Promise<ClashOverview['battlesPerDay']> {
		const today = Math.floor(Date.now() / DAY) * DAY;
		const first = today - (BATTLE_DAYS - 1) * DAY;

		const day = sql<number>`FLOOR(UNIX_TIMESTAMP(battleAt) / 86400)`;
		const rows = await this.server.db
			.selectFrom('api_battles')
			.where('battleAt', '>=', new Date(first))
			.select((eb) => [day.as('day'), eb.fn.countAll<number>().as('battles'), eb.fn.count<number>('attackerTag').distinct().as('attackers')])
			.groupBy(day)
			.execute();

		return Array.from({ length: BATTLE_DAYS }, (_, i) => {
			const start = first + i * DAY;
			const row = rows.find((row) => Number(row.day) * DAY === start);
			return { day: start, battles: Number(row?.battles ?? 0), attackers: Number(row?.attackers ?? 0) };
		});
	}

	private async getUnknownBattles() {
		const row = await this.server.db
			.selectFrom('api_battles')
			.where('archetypeId', 'is', null)
			.select((eb) => eb.fn.countAll<number>().as('battles'))
			.executeTakeFirst();
		return Number(row?.battles ?? 0);
	}

	private async getPartitionStats() {
		const { db } = this.server;
		const [partitionRows, partitions, pmax] = await Promise.all([
			sql<{ name: string; rowCount: number }>`
				SELECT
				    PARTITION_NAME AS name,
					TABLE_ROWS AS rowCount
				FROM information_schema.PARTITIONS
				WHERE TABLE_SCHEMA = DATABASE()
				    AND TABLE_NAME = 'api_battles'
			`.execute(db),
			getPartitions(db),
			sql<{ rowCount: number }>`SELECT COUNT(*) AS rowCount FROM api_battles PARTITION (pmax)`.execute(db),
		]);

		return {
			partitions: partitions.map((partition) => ({
				name: partition.name,
				end: partition.end === null ? null : Number(partition.end),
				rows: Number(partitionRows.rows.find((row) => row.name === partition.name)?.rowCount ?? 0),
			})),
			pmaxRows: Number(pmax.rows[0]?.rowCount ?? 0),
		};
	}

	public async getTierNames() {
		if (this.tierNames) {
			return this.tierNames;
		}
		const { clashAPI } = this.server;
		if (!clashAPI.hasToken || clashAPI.paused) {
			return new Map<number, string>();
		}
		try {
			const tiers = await clashAPI.getLeagueTiers();
			this.tierNames = new Map(tiers.map((tier) => [tier.tier, tier.name]));
			return this.tierNames;
		} catch (err) {
			this.log.warn('Failed reading league tier names:', err);
			return new Map<number, string>();
		}
	}
}

function toTime(date: Date | null) {
	return date ? +date : null;
}

function countSchema(max: number) {
	const message = `Must be a whole number from 0 to ${max}`;
	return z.number().int(message).min(0, message).max(max, message);
}

function pickEditable(config: Readonly<BattleCollectorConfig>): EditableCollectorConfig {
	const editable = Object.fromEntries(EDITABLE_KEYS.map((key) => [key, config[key]])) as EditableCollectorConfig;
	return structuredClone(editable);
}

import { monitorEventLoopDelay } from 'node:perf_hooks';
import { setTimeout } from 'node:timers/promises';
import type { ExpressionBuilder } from 'kysely';
import type { Server } from '#server/api/Server.ts';
import { reparseUnknownBattles, storeBattles, toBattles } from '#server/clash/battles.ts';
import { ClashMaintenanceError, ClashNotFoundError, ClashPausedError, isTargetError } from '#server/clash/ClashAPI.ts';
import { PlayerDiscovery, type DiscoverySummary } from '#server/clash/PlayerDiscovery.ts';
import type { DB } from '#server/db-types.d.ts';
import { logger, type Logger } from '#server/logger.ts';
import type { UnknownId } from '#shared/shareCode.ts';
import { DAY, HOUR, MINUTE, SECOND, WEEK, formatDuration } from '#shared/utils.ts';

export type BattleCollectorSettings = {
	/** Whether to collect battles at all, which needs a Clash of Clans API token (see `ClashAPI`). On by default when there is one */
	enabled?: boolean;
	/** Overrides for {@link DEFAULT_CONFIG} */
	config?: Partial<BattleCollectorConfig>;
};

/**
 * Configurable variables for battle collection, read on every use, so they can be changed while running (durations are in milliseconds).
 *
 * Request budget with {@link DEFAULT_CONFIG}: ~8.4k players, each polled 1-4 times a day plus a daily profile = ~42k requests
 * a day = ~0.5 requests a second. Player discovery adds up to ~500 requests per run (~2k a day).
 */
export type BattleCollectorConfig = {
	/**
	 * How many players each town hall tracks, by town hall level (see `townHallQuota`).
	 *
	 * Town halls without a quota aren't tracked, except those newer than every town hall with one, which take the
	 * newest quota (so a new town hall is tracked as soon as it's released, without moving any other town hall's quota).
	 *
	 * Set so each town hall gets a similar number of counted battles (those that rank its armies), as far as its players allow:
	 * - The newest town halls' players attack the most, so they reach `maxBattlesPerPlayer` per army quickly, and more players add little but storage
	 * - Lower town halls' players attack far less, so they need more players for their top armies to have enough players to be confident in
	 * - The lowest town halls have fewer players in ranked, so their quotas are what can actually be filled
	 *
	 * A quota only fills if the API has ranked players at that town hall.
	 *
	 * NOTE: below TH7, you cannot play ranked battles (and API returning no data reflects that), so they have no quota.
	 */
	townHallQuotas: Record<number, number>;

	// Polling
	/** How often players who attacked within {@link activeWindow} are polled */
	activePollInterval: number;
	/** How often everyone else is polled. Must stay under ~2 days, as battle logs only hold the last 16 attacks */
	idlePollInterval: number;
	/** How recently a player must have attacked to be polled every {@link activePollInterval} */
	activeWindow: number;
	/** How often a player's profile (town hall and league tier) is refreshed */
	profileMaxAge: number;
	/** How many due players are picked at once */
	pollBatchSize: number;
	/** Pause between players, so a backlog (e.g. on first start) is worked through steadily */
	playerDelay: number;
	/** How long to wait when nobody is due */
	idleDelay: number;

	// Discovery
	/** How often players are discovered (and inactive players untracked) */
	discoveryInterval: number;
	/** Players without an attack for this long are untracked, freeing their slot */
	inactiveAfter: number;
	/** Most profiles checked per discovery run */
	maxProfileChecks: number;
	/** Most league groups read per discovery run (100 players each) */
	maxLeagueGroups: number;
	/** Most clans read per discovery run (up to 50 players each, with their town halls and tiers) */
	maxClans: number;
	/** Most attackers (seen in tracked players' defenses) considered per discovery run */
	maxDefenseAttackers: number;
	/** Countries whose rankings are read per discovery run (in turn), besides the global rankings */
	rankingCountriesPerRun: number;
	/** Players read per rankings request */
	rankingLimit: number;
};

export const DEFAULT_CONFIG: BattleCollectorConfig = {
	townHallQuotas: { 19: 300, 18: 600, 17: 900, 16: 900, 15: 900, 14: 1100, 13: 1200, 12: 1200, 11: 1200, 10: 1300, 9: 1300, 8: 950, 7: 400 },

	activePollInterval: HOUR * 6,
	idlePollInterval: DAY,
	activeWindow: DAY,
	profileMaxAge: DAY,
	pollBatchSize: 50,
	playerDelay: SECOND / 4,
	idleDelay: MINUTE * 5,

	discoveryInterval: HOUR * 6,
	inactiveAfter: DAY * 7,
	maxProfileChecks: 400,
	maxLeagueGroups: 20,
	maxClans: 20,
	maxDefenseAttackers: 500,
	rankingCountriesPerRun: 10,
	rankingLimit: 200,
};

/**
 * A tracked player due a poll.
 */
type DuePlayer = {
	tag: string;
	townHall: number | null;
	townHallChangedAt: Date | null;
	leagueTier: number | null;
	leagueWeekStart: Date | null;
	trophies: number | null;
	profileFetchedAt: Date | null;
};

/**
 * Counts of what collection has done.
 */
type Stats = {
	/** Players polled */
	players: number;
	/** New battles stored */
	battles: number;
	/** Players untracked as they no longer exist */
	untracked: number;
	/** Failed players, and failed loops */
	failures: number;
};

/**
 * What the collection loop is doing.
 */
export type CollectorActivity =
	| 'stopped'
	| 'starting' // Re-parsing battles without an archetype, before collecting
	| 'paused' // Requests are paused (see `ClashAPI.pause`)
	| 'discovering'
	| 'polling'
	| 'idle' // Nobody is due
	| 'busy' // The server is busy
	| 'maintenance'
	| 'retrying'; // Waiting after a failure

/**
 * The collector's state, for monitoring.
 */
export type BattleCollectorStatus = {
	/** Whether collection is enabled (see {@link BattleCollectorSettings.enabled}) */
	enabled: boolean;
	/** Whether the collection loop is running */
	running: boolean;
	activity: CollectorActivity;
	/** When discovery next runs, if running */
	nextDiscoveryAt: Date | null;
	/** The last discovery run since starting */
	lastDiscovery: DiscoverySummary | null;
	/** Counts since starting */
	totals: Stats & { since: Date };
	/** IDs the game data didn't know, seen since starting */
	unknownIds: UnknownId[];
};

/**
 * How far behind polling is, for monitoring.
 */
export type PollingStatus = {
	tracked: number;
	/** Players never polled yet (e.g. newly tracked) */
	neverPolled: number;
	/** Players polled before, now due again */
	due: number;
	/** How long the most overdue player has been due, 0 if nobody is */
	maxOverdueMs: number;
};

/** Shortest wait while the API is under maintenance (see `ClashAPI.maintenanceRemaining`) */
const MIN_MAINTENANCE_DELAY = SECOND;

/** How soon a failed discovery run is retried */
const DISCOVERY_RETRY_DELAY = MINUTE * 30;

/** How often to check whether requests have been resumed (resuming also wakes the collector, see {@link BattleCollector.wake}) */
const PAUSED_DELAY = MINUTE;

/**
 * Max failures in a row polling the same player before they're skipped.
 *
 * A failure that isn't about the player (see `isTargetError`) usually means the API is failing as a whole, so the player stays due.
 * But, if it keeps failing on them, they'd stay first in line, and stall collection for everyone else.
 */
const MAX_PLAYER_FAILURES = 3;

/** Event loop delay (p99, in milliseconds) above which the server counts as busy, and collection waits */
const MAX_EVENT_LOOP_DELAY = 100;
/** How long to wait while the server is busy */
const BUSY_DELAY = SECOND * 5;
/** How long to wait after a failure, doubling with each failure in a row up to {@link MAX_ERROR_DELAY} */
const ERROR_DELAY = SECOND * 30;
/** Maximum failure retry delay ceiling */
const MAX_ERROR_DELAY = MINUTE * 15;

/**
 * Collects ranked and legend battles from the Clash of Clans API, for API armies.
 *
 * Runs in the background, in a single loop:
 * - discovery, every {@link BattleCollectorConfig.discoveryInterval}: keeps the tracked players topped up (see {@link PlayerDiscovery})
 * - polling, the rest of the time: reads due players' battle logs, storing new battles and their archetypes
 *
 * Unknown armies (e.g. a new troop before the game data is updated) are stored without an
 * archetype, and re-parsed later next deploy on start, when the game data has been updated.
 *
 * Restart safe - when players are due is kept in the database.
 */
export class BattleCollector {
	/**
	 * The config before any changes while running.
	 */
	public readonly defaults: Readonly<BattleCollectorConfig>;
	/**
	 * Read on every use, so its fields can be changed while running.
	 *
	 * NOTE: designed to be mutated in-place.
	 */
	public readonly config: BattleCollectorConfig;

	private server: Server;
	private log: Logger;
	private enabled: boolean;
	private discovery: PlayerDiscovery;

	/** The background loop, while running */
	private running?: Promise<void>;
	/** Controller to stop the loop */
	private disposeController = new AbortController();
	/** Controller to cut the current wait short (see {@link wake}) */
	private wakeController = new AbortController();

	/** When discovery next runs (0 meaning run in the next loop) */
	private nextDiscoveryAt = 0;
	/** Whether discovery should run now, whenever it's next due (see {@link requestDiscovery}) */
	private discoveryRequested = false;

	/** Stats that occasionally are logged (and immediately cleared) */
	private stats: Stats = { players: 0, battles: 0, untracked: 0, failures: 0 };
	/** Stats since starting (never cleared) */
	private totals: Stats & { since: Date } = { players: 0, battles: 0, untracked: 0, failures: 0, since: new Date() };

	private activity: CollectorActivity = 'stopped';
	private lastDiscovery: DiscoverySummary | null = null;

	/** Unknown IDs already warned about (by type and ID), so a game update doesn't warn once per battle */
	private reportedUnknownIds = new Map<string, UnknownId>();

	/** Failures in a row per player tag (see {@link MAX_PLAYER_FAILURES}) */
	private playerFailures = new Map<string, number>();
	/** When each skipped player (by tag) can next be polled */
	private skippedUntil = new Map<string, number>();

	private loopDelay = monitorEventLoopDelay();

	constructor(server: Server, settings: BattleCollectorSettings = {}) {
		this.server = server;
		this.log = logger('clash-armies:battle-collector');
		this.enabled = settings.enabled ?? server.clashAPI.hasToken;
		this.defaults = Object.freeze({ ...DEFAULT_CONFIG, ...settings.config });
		this.config = structuredClone(this.defaults);
		this.discovery = new PlayerDiscovery(server, this.config);
	}

	/**
	 * Starts collecting in the background, if enabled.
	 *
	 * NOTE: must run after game data is loaded.
	 */
	public start() {
		if (!this.enabled) {
			return;
		}
		if (!this.server.clashAPI.hasToken) {
			this.log.warn('Battle collection is enabled, but missing API token, so not starting');
			return;
		}
		if (this.running) {
			return;
		}

		this.log.info('Starting battle collection');
		this.loopDelay.enable();
		this.activity = 'starting';
		this.totals.since = new Date();
		this.running = this.run();
	}

	/**
	 * Cuts the current wait short, so a change (e.g. resuming requests, or new config) applies straight away.
	 */
	public wake() {
		this.wakeController.abort();
		this.wakeController = new AbortController();
	}

	/**
	 * The collector's state (see {@link BattleCollectorStatus}).
	 */
	public get status(): BattleCollectorStatus {
		return {
			enabled: this.enabled,
			running: this.running !== undefined,
			activity: this.activity,
			nextDiscoveryAt: this.running && this.nextDiscoveryAt ? new Date(this.nextDiscoveryAt) : null,
			lastDiscovery: this.lastDiscovery,
			totals: { ...this.totals },
			unknownIds: Array.from(this.reportedUnknownIds.values()),
		};
	}

	/**
	 * How far behind polling is (see {@link PollingStatus}).
	 *
	 * NOTE: when players are due, mirrors {@link getDuePlayers}.
	 */
	public async getPollingStatus(): Promise<PollingStatus> {
		const now = Date.now();
		const rows = await this.server.db
			.selectFrom('api_players as p')
			.select((eb) => ['p.lastPolledAt', this.attackedRecently(eb, now).as('active')])
			.execute();

		let neverPolled = 0;
		let due = 0;
		let maxOverdueMs = 0;
		for (const row of rows) {
			if (!row.lastPolledAt) {
				neverPolled++;
				continue;
			}
			const interval = row.active ? Math.min(this.config.activePollInterval, this.config.idlePollInterval) : this.config.idlePollInterval;
			const overdue = now - +row.lastPolledAt - interval;
			if (overdue >= 0) {
				due++;
				maxOverdueMs = Math.max(maxOverdueMs, overdue);
			}
		}

		return { tracked: rows.length, neverPolled, due, maxOverdueMs };
	}

	/**
	 * Re-parses battles stored without an archetype (see {@link reparseUnknownBattles}).
	 */
	public async reparseUnknownBattles() {
		const t0 = performance.now();
		const { checked, resolved } = await reparseUnknownBattles(this.server.db, this.server.gameData);
		if (!checked) {
			return;
		}
		const t1 = performance.now();
		const duration = formatDuration(t1 - t0);
		this.log.info(`Re-parsed ${checked} battles without an archetype, ${resolved} now have one (${duration})`);
	}

	/**
	 * Runs discovery as soon as possible in the collection loop (e.g. after raising a quota), rather than when next due.
	 *
	 * Cuts the current batch of polling short, leaving the rest of it due.
	 */
	public requestDiscovery() {
		this.discoveryRequested = true;
		this.wake();
	}

	/**
	 * Runs discovery once (see {@link PlayerDiscovery.run}).
	 */
	public async discoverPlayers() {
		this.lastDiscovery = await this.discovery.run();
	}

	/**
	 * Polls one batch of due players (see {@link BattleCollectorConfig.pollBatchSize}).
	 *
	 * Players are due when:
	 * - they've never been polled (these go first);
	 * - they were last polled {@link BattleCollectorConfig.activePollInterval} ago, and attacked within {@link BattleCollectorConfig.activeWindow};
	 * - they were last polled {@link BattleCollectorConfig.idlePollInterval} ago.
	 *
	 * Players skipped after failing aren't due for a while.
	 *
	 * @throws {ClashAPIError} on failures that aren't about a single player (e.g. maintenance or a bad token), leaving the rest of the batch due
	 *
	 * @returns how many players were due
	 */
	public async pollDuePlayers(): Promise<number> {
		const players = await this.getDuePlayers();

		for (const [i, player] of players.entries()) {
			if (i > 0) {
				await this.sleep(this.config.playerDelay);
			}

			await this.waitUntilNotBusy();

			this.disposeController.signal.throwIfAborted();

			// Leaves the rest of the batch due
			if (this.server.clashAPI.paused || this.discoveryRequested) {
				break;
			}

			this.activity = 'polling';
			await this.pollPlayer(player);
		}

		return players.length;
	}

	private async run() {
		try {
			await this.reparseUnknownBattles();
		} catch (err) {
			this.log.error('Failed re-parsing battles without an archetype:', err);
		}

		let failures = 0;
		while (!this.disposeController.signal.aborted) {
			if (this.server.clashAPI.paused) {
				if (this.activity !== 'paused') {
					this.log.info('Clash API requests are paused, so collection is waiting until resumed');
					this.activity = 'paused';
				}
				await this.sleep(PAUSED_DELAY);
				continue;
			}

			try {
				await this.discoverIfDue();

				const polled = await this.pollDuePlayers();
				failures = 0;
				if (polled === 0) {
					this.activity = 'idle';
					await this.sleep(this.config.idleDelay);
				}
			} catch (err) {
				if (this.disposeController.signal.aborted) {
					break;
				}
				if (err instanceof ClashPausedError) {
					// Paused part way through, so wait (see above)
					continue;
				}
				if (err instanceof ClashMaintenanceError) {
					const delay = Math.max(this.server.clashAPI.maintenanceRemaining, MIN_MAINTENANCE_DELAY);
					this.log.info(`Clash of Clans API is under maintenance, pausing for ${formatDuration(delay)}`);
					this.activity = 'maintenance';
					await this.sleep(delay);
					continue;
				}

				failures++;
				this.count('failures');

				const delay = backoffDelay(failures - 1);
				const delayFormatted = formatDuration(delay);
				this.log.error(`Battle collection failed (retrying in ${delayFormatted}):`, err);
				this.activity = 'retrying';
				await this.sleep(delay);
			}
		}

		this.activity = 'stopped';
	}

	/**
	 * Runs discovery when it's due, or requested (see {@link requestDiscovery}).
	 *
	 * NOTE: a failure (other than maintenance) is logged and retried later, so it never holds up polling.
	 */
	private async discoverIfDue() {
		if (!this.discoveryRequested && Date.now() < this.nextDiscoveryAt) {
			return;
		}

		this.logSummary();
		this.activity = 'discovering';

		try {
			await this.discoverPlayers();
			this.nextDiscoveryAt = Date.now() + this.config.discoveryInterval;
		} catch (err) {
			// Paused or under maintenance, so it runs again once requests can be sent
			if (err instanceof ClashMaintenanceError || err instanceof ClashPausedError || this.disposeController.signal.aborted) {
				throw err;
			}
			const formattedDelay = formatDuration(DISCOVERY_RETRY_DELAY);
			this.log.error(`Player discovery failed (retrying in ${formattedDelay}):`, err);
			this.nextDiscoveryAt = Date.now() + DISCOVERY_RETRY_DELAY;
		}
		this.discoveryRequested = false;
	}

	private async getDuePlayers(): Promise<DuePlayer[]> {
		const now = Date.now();
		const skipped = this.getSkippedTags(now);

		return (
			this.server.db
				.selectFrom('api_players as p')
				.$if(skipped.length > 0, (qb) => qb.where('p.tag', 'not in', skipped))
				.where((eb) =>
					eb.or([
						eb('p.lastPolledAt', 'is', null),
						eb('p.lastPolledAt', '<', new Date(now - this.config.idlePollInterval)),
						eb.and([eb('p.lastPolledAt', '<', new Date(now - this.config.activePollInterval)), this.attackedRecently(eb, now)]),
					])
				)
				.select(['p.tag', 'p.townHall', 'p.townHallChangedAt', 'p.leagueTier', 'p.leagueWeekStart', 'p.trophies', 'p.profileFetchedAt'])
				// NULLs sort first, so never polled players go first
				.orderBy('p.lastPolledAt', 'asc')
				.limit(this.config.pollBatchSize)
				.execute()
		);
	}

	/**
	 * Whether a tracked player (`p`) attacked within {@link BattleCollectorConfig.activeWindow}.
	 */
	private attackedRecently(eb: ExpressionBuilder<DB & { p: DB['api_players'] }, 'p'>, now: number) {
		return eb.exists(
			eb
				.selectFrom('api_battles as b')
				.select('b.attackerTag')
				.whereRef('b.attackerTag', '=', 'p.tag')
				// Bounded, so only recent partitions are searched
				.where('b.battleAt', '>', new Date(now - this.config.activeWindow))
		);
	}

	/**
	 * Polls a single player:
	 * - Refreshes their profile if due
	 * - Then stores new battles from their battle log
	 *
	 * A refreshed profile is only saved along with their battles, so if reading their log fails, the retry still
	 * knows their tier from before the refresh (see `BattleLogOwner.previousLeague`).
	 *
	 * A player who no longer exists (e.g. banned or deleted) is untracked.
	 *
	 * @throws {ClashAPIError} on failures that aren't about this player, leaving them due
	 */
	private async pollPlayer(player: DuePlayer) {
		try {
			let { townHall, townHallChangedAt, leagueTier, leagueWeekStart, trophies } = player;
			let profileFetchedAt: Date | undefined;
			if (townHall === null || this.isProfileDue(player)) {
				const profile = await this.server.clashAPI.getPlayer(player.tag);
				if (!PlayerDiscovery.isTrackable(profile)) {
					await this.server.db.deleteFrom('api_players').where('tag', '=', player.tag).execute();
					this.playerFailures.delete(player.tag);
					this.log.warn(`Untracked player ${player.tag}, whose profile is un-trackable`);
					this.count('untracked');
					return;
				}
				profileFetchedAt = new Date();
				if (townHall !== null && townHall !== profile.townHall) {
					// They upgraded at some point since their profile was last fetched, so battles since then are at either town hall
					townHallChangedAt = profileFetchedAt;
				}
				townHall = profile.townHall;
				leagueTier = profile.leagueTier.tier;
				leagueWeekStart = profile.leagueWeekStart;
				trophies = profile.trophies;
				this.discovery.rememberProfile(profile);
			}

			const entries = await this.server.clashAPI.getBattleLog(player.tag);
			// The tier from before any refresh, for battles from the end of a week that just ended
			const previousLeague = { tier: player.leagueTier, weekStart: player.leagueWeekStart };
			const owner = { tag: player.tag, townHall, townHallChangedAt, leagueTier, leagueWeekStart, previousLeague, trophies };
			const { battles, unknown } = toBattles(owner, entries, this.server.gameData);
			this.reportUnknownIds(unknown);

			const inserted = await this.server.db.transaction().execute(async (tx) => {
				const inserted = await storeBattles(tx, battles);
				const profile = profileFetchedAt ? { townHall, townHallChangedAt, leagueTier, leagueWeekStart, trophies, profileFetchedAt } : {};
				await tx
					.updateTable('api_players')
					.where('tag', '=', player.tag)
					.set({ ...profile, lastPolledAt: new Date() })
					.execute();
				return inserted;
			});
			this.playerFailures.delete(player.tag);

			this.count('players');
			this.count('battles', inserted);
		} catch (err) {
			if (err instanceof ClashNotFoundError) {
				await this.server.db.deleteFrom('api_players').where('tag', '=', player.tag).execute();
				this.log.info(`Untracked player ${player.tag}, who no longer exists`);
				this.count('untracked');
				return;
			}
			if (isTargetError(err) || this.countPlayerFailure(player.tag, err) >= MAX_PLAYER_FAILURES) {
				this.playerFailures.delete(player.tag);
				this.skipPlayer(player.tag);
				this.log.warn(`Skipped polling player ${player.tag}:`, err);
				this.count('failures');
				return;
			}
			throw err;
		}
	}

	/**
	 * Leaves a player out of polling for {@link BattleCollectorConfig.activePollInterval}, as retrying straight away won't help.
	 *
	 * Only kept in memory, so they're tried again after a restart.
	 */
	private skipPlayer(tag: string) {
		this.skippedUntil.set(tag, Date.now() + this.config.activePollInterval);
	}

	/**
	 * Tags of the players currently skipped, forgetting those who can be polled again.
	 */
	private getSkippedTags(now: number) {
		for (const [tag, until] of this.skippedUntil) {
			if (until <= now) {
				this.skippedUntil.delete(tag);
			}
		}
		return Array.from(this.skippedUntil.keys());
	}

	/**
	 * Counts a failure polling a player, returning their failures in a row.
	 */
	private countPlayerFailure(tag: string, err: unknown) {
		// Pausing, maintenance and stopping aren't failures
		if (err instanceof ClashPausedError || err instanceof ClashMaintenanceError || this.disposeController.signal.aborted) {
			return 0;
		}
		const failures = (this.playerFailures.get(tag) ?? 0) + 1;
		this.playerFailures.set(tag, failures);
		return failures;
	}

	/**
	 * Whether a player's profile needs refreshing.
	 *
	 * Either once it's {@link BattleCollectorConfig.profileMaxAge} old, or once their league
	 * week is over (as their tier may have changed, so is no longer known for new battles).
	 */
	private isProfileDue(player: DuePlayer) {
		const now = Date.now();
		if (!player.profileFetchedAt || now - +player.profileFetchedAt >= this.config.profileMaxAge) {
			return true;
		}
		return player.leagueWeekStart !== null && now >= +player.leagueWeekStart + WEEK;
	}

	/**
	 * Waits while the server is busy (measured by high event loop delay).
	 */
	private async waitUntilNotBusy() {
		while (!this.disposeController.signal.aborted) {
			// Delay since the last check (in nanoseconds), or 0 if no samples (i.e. not enabled)
			const delay = this.loopDelay.percentile(99) / 1e6;
			this.loopDelay.reset();
			if (delay <= MAX_EVENT_LOOP_DELAY) {
				return;
			}
			const delayFormatted = formatDuration(delay);
			const busyDelayFormatted = formatDuration(BUSY_DELAY);
			this.log.debug(`Server busy (event loop delay p99 ${delayFormatted}), pausing for ${busyDelayFormatted}`);
			this.activity = 'busy';
			await this.sleep(BUSY_DELAY);
		}
	}

	private reportUnknownIds(unknown: UnknownId[]) {
		for (const { type, clashId } of unknown) {
			const key = `${type}:${clashId}`;
			if (!this.reportedUnknownIds.has(key)) {
				this.reportedUnknownIds.set(key, { type, clashId });
				this.log.warn(`Battles have an unknown ${type} (clash ID ${clashId}) - game data likely needs updating`);
			}
		}
	}

	private count(stat: keyof Stats, amount = 1) {
		this.stats[stat] += amount;
		this.totals[stat] += amount;
	}

	private logSummary() {
		const { players, battles, untracked, failures } = this.stats;
		if (players || untracked || failures) {
			this.log.info(`Since last summary: polled ${players} players, stored ${battles} new battles, untracked ${untracked} players, ${failures} failures`);
		}
		this.stats = { players: 0, battles: 0, untracked: 0, failures: 0 };
	}

	/**
	 * Waits `ms`, bailing early when disposed or woken (see {@link wake}).
	 */
	private async sleep(ms: number) {
		try {
			const signal = AbortSignal.any([this.disposeController.signal, this.wakeController.signal]);
			await setTimeout(ms, undefined, { ref: false, signal });
		} catch {
			// Ignore (aborted, i.e. disposed).
		}
	}

	public async dispose() {
		this.disposeController.abort();
		await this.running;
		this.loopDelay.disable();
	}
}

/**
 * How long to wait before a retry, starting at {@link ERROR_DELAY}, doubling each time up to the max ({@link MAX_ERROR_DELAY}).
 *
 * Designed for the collection loop, which is one potential retry at once, so no randomness is added.
 *
 * @param retry 0 for the first retry
 */
function backoffDelay(retry: number) {
	return Math.min(ERROR_DELAY * 2 ** retry, MAX_ERROR_DELAY);
}

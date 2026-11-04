import { setTimeout } from 'node:timers/promises';
import { COC_API_TOKEN } from '$app/env/private';
import z from 'zod';
import { logger, type Logger } from '#server/logger.ts';
import { RequestLimiter, type RequestLimiterOptions } from '#server/RequestLimiter.ts';
import { HTTPApi, HTTPError } from '#shared/http.ts';
import { SECOND, MINUTE } from '#shared/utils.ts';

export type ClashAPISettings = {
	/**
	 * Clash of Clans API token created at https://developer.clashofclans.com, whitelisted by IP.
	 *
	 * @default `COC_API_TOKEN` environment variable
	 */
	token?: string;
	/**
	 * Overrides for request limits, mainly for tests.
	 */
	limits?: Partial<ClashAPILimits>;
	/**
	 * Overrides for retrying failed requests, mainly for tests.
	 */
	retries?: Partial<ClashAPIRetries>;
	/**
	 * How long after a maintenance response (503) requests fail straight away without being sent (in milliseconds).
	 *
	 * Maintenance can potentially last a while, so failing (rather than waiting) lets callers skip doing any work until it's over
	 *
	 * @default 5 minutes
	 */
	maintenancePause?: number;
};

/**
 * How requests are limited, to stay within the API's rate limits (and to not overload our own process).
 *
 * These limits are undocumented, with no response rate limit headers, but ~85 req/s seemed
 * to be the upper bound when I was experimenting, so we want to stay a fair bit under that.
 *
 * API docs mention the Clash of Clans API discord server (https://discord.gg/clashapi)
 * which has an FAQ thread about these (albeit a few years old now), stating:
 * > There isn't an official rate limit figure provided, however we have tested 30-40 requests per
 * > second without issues. If you exceed the rate limit, the API will respond with a 429 error and
 * > you will be temporarily unable to make API requests with that token (it can last 1 hour).
 */
export type ClashAPILimits = RequestLimiterOptions & {
	/** How long a request may take before it's aborted (in milliseconds), so a stuck request can't hold up the rest */
	requestTimeout: number;
};

/**
 * How failed requests are retried.
 *
 * Only failures likely to pass are retried (e.g. 429).
 */
export type ClashAPIRetries = {
	/** Maximum retries after the first attempt before giving up */
	maxRetries: number;
	/**
	 * Delay before the first retry (in milliseconds), doubling for each retry after, with some randomness (up to half the value) so retries don't line up.
	 *
	 * NOTE: on a 429 (hit rate limits) every request is paused for this long, not just the one retried.
	 */
	baseDelay: number;
	/**
	 * Longest delay before a retry (in milliseconds), before the randomness.
	 *
	 * In practice if {@link maxRetries} is low enough, this option is not needed.
	 */
	maxDelay: number;
};

/**
 * Counts of the requests made since the client was created (i.e. since the server started), for monitoring.
 */
export type ClashAPIStats = {
	/** When counting started */
	since: Date;
	/** Requests sent, retries included (not those failed before sending, e.g. while paused) */
	sent: number;
	/** How many sent requests were retries */
	retries: number;
	/** Failed requests by status */
	failures: Record<number, number>;
	/** The most recent failure */
	lastFailure: { at: Date; message: string } | null;
};

/**
 * Information about a single league tier.
 */
export type LeagueTier = {
	/** The API's ID for the tier, e.g. 105000036 for Legend I */
	id: number;
	/** 0 for Unranked, up to 36 for Legend I (simpler to store and compare than the ID) */
	tier: number;
	/** e.g. "Legend I" */
	name: string;
};

/**
 * A location ranking
 *
 * A country, or a wider area (e.g. "Europe", "International").
 */
export type Location = {
	/** e.g. 32000006 */
	id: number;
	/** e.g. "United Kingdom" */
	name: string;
	isCountry: boolean;
};

/**
 * A player in a location's rankings.
 */
export type PlayerRanking = {
	/** Player tag, e.g. #YV9PYY8C */
	tag: string;
	/** Position in the location's rankings, starting at 1 */
	rank: number;
	/** Number of trophies the user has */
	trophies: number;
	/** The player's current league tier */
	leagueTier: LeagueTier;
};

/**
 * A player's profile.
 */
export type Player = {
	/** Player tag, e.g. #YV9PYY8C */
	tag: string;
	/** The player's current town hall level */
	townHall: number;
	/** The player's current league tier */
	leagueTier: LeagueTier;
	/** Number of trophies the player has */
	trophies: number;
	/** The player's clan, null when they're not in one */
	clanTag: string | null;
	/** The player's current weekly league group, null when they're not in one */
	leagueGroup: LeagueGroupRef | null;
	/**
	 * When the league week of their current group started, null when they're not in one (e.g. in Legend I).
	 *
	 * Tiers only change between weeks, so {@link leagueTier} applies from this until a week after it.
	 */
	leagueWeekStart: Date | null;
};

/**
 * A member of a clan.
 */
export type ClanMember = {
	/** Player tag, e.g. #YV9PYY8C */
	tag: string;
	/** The player's current town hall level */
	townHall: number;
	/** The player's current league tier, null if not given */
	leagueTier: LeagueTier | null;
	/** Number of trophies the player has */
	trophies: number;
};

/**
 * Identifies a league group.
 */
export type LeagueGroupRef = {
	tag: string;
	/** Identifies the league week, being when it started (in unix seconds), e.g. 1792386000 for Monday 2026-10-19 05:00 UTC */
	seasonId: number;
};

/**
 * A weekly league group: the (up to) 100 players a player is ranked against.
 */
export type LeagueGroup = {
	members: LeagueGroupMember[];
};

/**
 * A player in a league group.
 */
export type LeagueGroupMember = {
	/** Player tag, e.g. #YV9PYY8C */
	tag: string;
	/** League trophies earned this week */
	trophies: number;
	/** Attacks won this week */
	attackWins: number;
	/** Attacks lost this week */
	attackLosses: number;
};

/**
 * The kind of battle.
 *
 * Anything not recognised (e.g. a new mode after a game update) is "other".
 */
export type BattleType = 'legend' | 'ranked' | 'homeVillage' | 'other';

/**
 * A battle in a player's battle log, from that player's point of view.
 */
export type BattleLogEntry = {
	battleType: BattleType;
	/** Whether the player attacked, rather than defended */
	attack: boolean;
	/**
	 * The other player in the battle, e.g. #YV9PYY8C.
	 *
	 * Null when there wasn't one (seen on ranked attacks with every stat 0, e.g. a match that was never played)
	 */
	opponentTag: string | null;
	/** The other player's town hall level, null when there wasn't one (see {@link opponentTag}) */
	opponentTownHall: number | null;
	/**
	 * The attacker's army, also on defenses (so the opponent's).
	 *
	 * Null when they didn't deploy anything
	 */
	armyShareCode: string | null;
	stars: number;
	destructionPercentage: number;
	/** How long the attack lasted */
	durationSeconds: number;
	battleAt: Date;
};

const API_BASE = 'https://api.clashofclans.com/v1';

const DEFAULT_LIMITS: ClashAPILimits = {
	maxConcurrent: 2,
	maxPerSecond: 20,
	requestTimeout: SECOND * 15,
};

const DEFAULT_RETRIES: ClashAPIRetries = {
	maxRetries: 3,
	baseDelay: SECOND,
	maxDelay: SECOND * 30,
};

/** Statuses of failed requests worth retrying */
const RETRY_STATUSES = new Set([0, 429, 502, 504]);

const DEFAULT_MAINTENANCE_PAUSE = MINUTE * 5;

/** League tier IDs count up from this */
const LEAGUE_TIER_ID_BASE = 105_000_000;

/** The league group tag given to players not in a group */
const NO_LEAGUE_GROUP_TAG = '#0';

/** Timestamps look like `20261017T123456.000Z` (always UTC) */
const CLASH_TIME_PATTERN = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})\.(\d{3})Z$/;

/**
 * Battle types map as returned by the API to our format.
 */
const BATTLE_TYPES: Record<string, BattleType> = {
	legend: 'legend',
	ranked: 'ranked',
	homevillage: 'homeVillage',
};

const ErrorBodySchema = z.object({
	reason: z.string().optional(),
	message: z.string().optional(),
});

const leagueTierSchema = z
	.object({
		// NOTE: max is not enforced in the off chance that more leagues are added.
		id: z.number().int().min(LEAGUE_TIER_ID_BASE),
		name: z.string(),
	})
	.transform(({ id, name }) => ({ id, tier: id - LEAGUE_TIER_ID_BASE, name })) satisfies z.ZodType<LeagueTier>;
const leagueTierResponseSchema = z.object({ items: z.array(leagueTierSchema) });

const locationSchema = z.object({
	id: z.number().int(),
	name: z.string(),
	isCountry: z.boolean(),
}) satisfies z.ZodType<Location>;
const locationsResponseSchema = z.object({ items: z.array(locationSchema) });

const playerRankingSchema = z.object({
	tag: z.string(),
	rank: z.number().int(),
	trophies: z.number().int(),
	leagueTier: leagueTierSchema,
}) satisfies z.ZodType<PlayerRanking>;
const playerRankingsResponseSchema = z.object({ items: z.array(playerRankingSchema) });

const playerSchema = z
	.object({
		tag: z.string(),
		townHallLevel: z.number().int(),
		leagueTier: leagueTierSchema,
		trophies: z.number().int(),
		clan: z.object({ tag: z.string() }).optional(),
		// "#0" or missing when not in a group (e.g. missing in Legend I, which has no groups)
		currentLeagueGroupTag: z.string().optional(),
		currentLeagueSeasonId: z.number().int().optional(),
	})
	.transform(({ tag, townHallLevel, leagueTier, trophies, clan, currentLeagueGroupTag, currentLeagueSeasonId }) => {
		// NOTE: players not in a group (e.g. in Legend I) can still have an old season ID, so it's only used with a group
		const leagueGroup =
			!currentLeagueGroupTag || currentLeagueGroupTag === NO_LEAGUE_GROUP_TAG || !currentLeagueSeasonId
				? null
				: { tag: currentLeagueGroupTag, seasonId: currentLeagueSeasonId };
		return {
			tag,
			townHall: townHallLevel,
			leagueTier,
			trophies,
			clanTag: clan?.tag ?? null,
			leagueGroup,
			leagueWeekStart: leagueGroup ? new Date(leagueGroup.seasonId * 1000) : null,
		};
	}) satisfies z.ZodType<Player>;

const clanMemberSchema = z
	.object({
		tag: z.string(),
		townHallLevel: z.number().int(),
		leagueTier: leagueTierSchema.optional(),
		trophies: z.number().int(),
	})
	.transform((member) => ({
		tag: member.tag,
		townHall: member.townHallLevel,
		leagueTier: member.leagueTier ?? null,
		trophies: member.trophies,
	})) satisfies z.ZodType<ClanMember>;
const clanMembersResponseSchema = z.object({ items: z.array(clanMemberSchema) });

const leagueGroupMemberSchema = z
	.object({
		playerTag: z.string(),
		leagueTrophies: z.number().int(),
		attackWinCount: z.number().int(),
		attackLoseCount: z.number().int(),
	})
	.transform((member) => ({
		tag: member.playerTag,
		trophies: member.leagueTrophies,
		attackWins: member.attackWinCount,
		attackLosses: member.attackLoseCount,
	})) satisfies z.ZodType<LeagueGroupMember>;
const leagueGroupSchema = z.object({ members: z.array(leagueGroupMemberSchema) }) satisfies z.ZodType<LeagueGroup>;

const clashTimeSchema = z.string().transform((value, ctx) => {
	const m = value.match(CLASH_TIME_PATTERN);
	if (!m) {
		ctx.addIssue({ code: 'custom', message: `Invalid timestamp "${value}"` });
		return z.NEVER;
	}
	const [, year, month, day, hour, minute, second, ms] = m.map(Number);
	return new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
});

const battleLogEntrySchema = z
	.object({
		battleType: z.string(),
		attack: z.boolean(),
		// Null (with a town hall of 0) when there was no opponent
		opponentPlayerTag: z.string().nullable(),
		// NOTE: reported one lower than the real town hall (e.g. 17 for a TH18 player)
		opponentTownHallLevel: z.number().int(),
		armyShareCode: z.string().nullable(),
		stars: z.number().int().min(0).max(3),
		destructionPercentage: z.number().min(0).max(100),
		battleTime: z.number().int().min(0),
		battleTimestamp: clashTimeSchema,
	})
	.transform((entry) => ({
		battleType: BATTLE_TYPES[entry.battleType.toLowerCase().replaceAll('_', '')] ?? 'other',
		attack: entry.attack,
		opponentTag: entry.opponentPlayerTag || null,
		opponentTownHall: entry.opponentPlayerTag ? entry.opponentTownHallLevel + 1 : null,
		armyShareCode: entry.armyShareCode || null,
		stars: entry.stars,
		destructionPercentage: entry.destructionPercentage,
		durationSeconds: entry.battleTime,
		battleAt: entry.battleTimestamp,
	})) satisfies z.ZodType<BattleLogEntry>;
// Entries are validated one by one (see `getBattleLog`)
const battleLogResponseSchema = z.object({ items: z.array(z.unknown()) });

/*
 * Client for the official Clash of Clans API: https://developer.clashofclans.com
 *
 * Responses are validated, and normalised.
 */
export class ClashAPI {
	private log: Logger;
	private http: HTTPApi;
	private token?: string;
	private limiter: RequestLimiter;
	private retries: ClashAPIRetries;
	private maintenancePause: number;
	/** Requests fail straight away until this (see {@link ClashAPISettings.maintenancePause}) */
	private maintenanceUntil = 0;
	/** Requests fail straight away while paused (see {@link pause}) */
	private _paused = false;
	/** Controller to abort requests in-flight */
	private disposeController = new AbortController();

	private _stats: ClashAPIStats = { since: new Date(), sent: 0, retries: 0, failures: {}, lastFailure: null };

	constructor(settings: ClashAPISettings = {}) {
		const limits = { ...DEFAULT_LIMITS, ...settings.limits };
		this.log = logger('clash-armies:clash-api');
		this.http = new HTTPApi({ logErrors: false, timeout: limits.requestTimeout });
		this.token = settings.token ?? COC_API_TOKEN;
		this.limiter = new RequestLimiter({ maxConcurrent: limits.maxConcurrent, maxPerSecond: limits.maxPerSecond });
		this.retries = { ...DEFAULT_RETRIES, ...settings.retries };
		this.maintenancePause = settings.maintenancePause ?? DEFAULT_MAINTENANCE_PAUSE;
	}

	/**
	 * Makes a GET request, validating the response against the schema given.
	 *
	 * Requests are limited (see {@link ClashAPILimits}), and retried if they fail (see {@link ClashAPIRetries}).
	 *
	 * @param path path after the API version, e.g. "/leaguetiers"
	 *
	 * @throws {ClashNotFoundError} on a 404
	 * @throws {ClashMaintenanceError} on a 503, or for a while after one (see {@link ClashAPISettings.maintenancePause})
	 * @throws {ClashPausedError} while paused (see {@link pause})
	 * @throws {ClashAPIError} on any other failed request, or if the response doesn't match the schema
	 * @throws {DOMException} an `AbortError` if disposed before it finished
	 */
	public async request<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
		if (!this.token) {
			throw new ClashAPIError('No Clash of Clans API token set', 0);
		}
		if (this._paused) {
			throw new ClashPausedError(`Request to "${path}" not sent, as requests are paused`);
		}

		// Don't accidentally allow requests to be made if we're disposed
		this.disposeController.signal.throwIfAborted();

		const body = await this.send(path);

		this.log.debug(`Request "${path}" body:`, body);

		const result = schema.safeParse(body);
		if (!result.success) {
			this.log.error(`Unexpected response from "${path}"`, result.error.issues);
			const err = new ClashAPIError(`Unexpected response from "${path}"`, 200);
			this.recordFailure(err);
			throw err;
		}

		this.log.debug(`Request "${path}" parsed body:`, result.data);

		return result.data;
	}

	/**
	 * Sends a single request (once the limits allow).
	 *
	 * If the request fails and is retryable, the request will be retried in line with {@link ClashAPIRetries} settings.
	 *
	 * @returns the response body.
	 */
	private async send(path: string): Promise<unknown> {
		for (let retry = 0; ; retry++) {
			try {
				return await this.sendOnce(path);
			} catch (err: unknown) {
				if (!(err instanceof ClashAPIError) || err instanceof ClashPausedError || !RETRY_STATUSES.has(err.status) || retry >= this.retries.maxRetries) {
					throw err;
				}

				this._stats.retries++;
				const delay = backoffDelay(this.retries, retry);
				const delayFormatted = (delay / SECOND).toFixed(1);
				const retryFormatted = retry + 1; // First retry value is 0, which reads weird
				this.log.warn(`Request "${path}" failed: ${err.message} (retrying in ${delayFormatted}s [${retryFormatted}/${this.retries.maxRetries}])`);

				if (err.status === 429) {
					// Rate limited, so slow down every request, not just this one (going over again can lock the token out)
					this.limiter.pause(delay);
				}
				await setTimeout(delay, undefined, { ref: false, signal: this.disposeController.signal });
			}
		}
	}

	/**
	 * Sends a single request (once the limits allow).
	 *
	 * @returns the response body.
	 */
	private async sendOnce(path: string): Promise<unknown> {
		try {
			return await this.limiter.run(() => {
				if (this._paused) {
					throw new ClashPausedError(`Request to "${path}" not sent, as requests are paused`);
				}
				if (performance.now() < this.maintenanceUntil) {
					throw new ClashMaintenanceError(`Request to "${path}" not sent, as the API is under maintenance`);
				}

				this._stats.sent++;

				return this.http.get(`${API_BASE}${path}`, {
					headers: {
						Authorization: `Bearer ${this.token}`,
						Accept: 'application/json',
					},
					signal: this.disposeController.signal,
				});
			});
		} catch (err: unknown) {
			// Prevent aborted in-flight requests looking like network/logic errors
			this.disposeController.signal.throwIfAborted();

			if (err instanceof HTTPError) {
				const clashError = toClashError(path, err);
				this.recordFailure(clashError);
				if (clashError instanceof ClashMaintenanceError) {
					this.maintenanceUntil = performance.now() + this.maintenancePause;
				}
				throw clashError;
			}
			throw err;
		}
	}

	/**
	 * Every league tier, lowest first (Unranked to Legend I at the time of adding this).
	 */
	public async getLeagueTiers(): Promise<LeagueTier[]> {
		const { items } = await this.request('/leaguetiers', leagueTierResponseSchema);
		return items;
	}

	/**
	 * Every location, i.e. what {@link getPlayerRankings} accepts.
	 */
	public async getLocations(): Promise<Location[]> {
		const { items } = await this.request('/locations', locationsResponseSchema);
		return items;
	}

	/**
	 * A location's top players by trophies, highest first.
	 *
	 * @param locationId "global", or a location's ID (see {@link getLocations})
	 * @param limit how many players to return
	 */
	public async getPlayerRankings(locationId: number | 'global', limit: number): Promise<PlayerRanking[]> {
		const path = `/locations/${locationId}/rankings/players?limit=${limit}`;
		const { items } = await this.request(path, playerRankingsResponseSchema);
		return items;
	}

	/**
	 * A player's profile.
	 *
	 * @param tag the player's tag, e.g. "#YV9PYY8C"
	 *
	 * @throws {ClashNotFoundError} if the player doesn't exist (e.g. deleted or banned)
	 */
	public async getPlayer(tag: string): Promise<Player> {
		// Since a player tag starts with a `#`, it must be encoded in the URL
		return this.request(`/players/${encodeURIComponent(tag)}`, playerSchema);
	}

	/**
	 * A player's recent battles, oldest first.
	 *
	 * Up to 50, but capped per type: the last 16 ranked attacks and the last 16 defenses.
	 *
	 * @param tag the player's tag, e.g. #YV9PYY8C
	 *
	 * Entries that don't match the expected shape are dropped (and logged), so one odd entry doesn't lose the whole log.
	 *
	 * @throws {ClashNotFoundError} if the player doesn't exist (e.g. deleted or banned)
	 */
	public async getBattleLog(tag: string): Promise<BattleLogEntry[]> {
		// Since a player tag starts with a `#`, it must be encoded in the URL
		const path = `/players/${encodeURIComponent(tag)}/battlelog`;
		const { items } = await this.request(path, battleLogResponseSchema);

		const entries: BattleLogEntry[] = [];
		const issues: z.core.$ZodIssue[] = [];
		for (const item of items) {
			const result = battleLogEntrySchema.safeParse(item);
			if (result.success) {
				entries.push(result.data);
			} else {
				issues.push(...result.error.issues);
			}
		}
		if (entries.length < items.length) {
			this.log.warn(`Dropped ${items.length - entries.length} of ${items.length} entries from "${path}" that didn't match the expected shape`, issues);
		}

		return entries;
	}

	/**
	 * A clan's members, with their town halls and tiers (saving a profile request each).
	 *
	 * @param clanTag the clan's tag, e.g. #2J2YUGCCY
	 *
	 * @throws {ClashNotFoundError} if the clan doesn't exist
	 */
	public async getClanMembers(clanTag: string): Promise<ClanMember[]> {
		// Since a clan tag starts with a `#`, it must be encoded in the URL
		const { items } = await this.request(`/clans/${encodeURIComponent(clanTag)}/members`, clanMembersResponseSchema);
		return items;
	}

	/**
	 * The members of a player's current league group.
	 *
	 * NOTE: only works for a player's *current* group, previous groups give a 500 status.
	 *
	 * @param group the group, from the player's profile ({@link Player.leagueGroup})
	 * @param playerTag a player in the group, e.g. #YV9PYY8C
	 */
	public async getLeagueGroup(group: LeagueGroupRef, playerTag: string): Promise<LeagueGroup> {
		// Since tags start with a `#`, they must be encoded in the URL
		const path = `/leaguegroup/${encodeURIComponent(group.tag)}/${group.seasonId}?playerTag=${encodeURIComponent(playerTag)}`;
		return this.request(path, leagueGroupSchema);
	}

	/**
	 * Whether a token is set, without which every request fails.
	 */
	public get hasToken() {
		return Boolean(this.token);
	}

	/**
	 * Statistics for requests made - see {@link ClashAPIStats}.
	 */
	public get stats(): ClashAPIStats {
		return structuredClone(this._stats);
	}

	/**
	 * How long until requests are sent again after a maintenance response (see {@link ClashAPISettings.maintenancePause}), 0 if they would be now.
	 */
	public get maintenanceRemaining() {
		return Math.max(0, this.maintenanceUntil - performance.now());
	}

	/**
	 * Whether requests are paused (see {@link pause}).
	 */
	public get paused() {
		return this._paused;
	}

	/**
	 * Pauses every request, so nothing uses the API until {@link resume}.
	 *
	 * Requests fail straight away with a {@link ClashPausedError}, including any waiting to be sent or retried.
	 *
	 * Requests in-flight aren't affected.
	 */
	public pause() {
		this._paused = true;
	}

	/**
	 * Resumes requests after {@link pause}.
	 */
	public resume() {
		this._paused = false;
	}

	private recordFailure(err: ClashAPIError) {
		this._stats.failures[err.status] = (this._stats.failures[err.status] ?? 0) + 1;
		this._stats.lastFailure = { at: new Date(), message: err.message };
	}

	public async dispose() {
		this.disposeController.abort();
		await this.limiter.dispose();
	}
}

/**
 * Any failed request, carrying the API's `reason` when it gave one.
 */
export class ClashAPIError extends Error {
	public name = 'ClashAPIError';
	/** HTTP status, or 0 if no response was received */
	public status: number;
	public reason?: string;

	constructor(message: string, status: number, reason?: string) {
		super(message);
		this.status = status;
		this.reason = reason;
	}
}

/**
 * The requested resource doesn't exist.
 */
export class ClashNotFoundError extends ClashAPIError {
	public name = 'ClashNotFoundError';

	constructor(message: string, reason?: string) {
		super(message, 404, reason);
	}
}

/**
 * The API is unavailable, usually due to in-game maintenance.
 */
export class ClashMaintenanceError extends ClashAPIError {
	public name = 'ClashMaintenanceError';

	constructor(message: string, reason?: string) {
		super(message, 503, reason);
	}
}

/**
 * Requests are paused (see {@link ClashAPI.pause}), so the request wasn't sent.
 */
export class ClashPausedError extends ClashAPIError {
	public name = 'ClashPausedError';

	constructor(message: string) {
		super(message, 0);
	}
}

/**
 * Whether a request failed because of what was requested (e.g. a deleted player, or a response that didn't match the schema),
 * rather than the API as a whole (e.g. maintenance, rate limits, a bad token, or it being unreachable).
 *
 * Retrying a target error won't help, but other requests should still work.
 */
export function isTargetError(err: unknown): err is ClashAPIError {
	// NOTE: a response that doesn't match the schema is a 200
	return err instanceof ClashAPIError && (err.status === 200 || err.status === 400 || err.status === 404);
}

/**
 * How long to wait before a retry, doubling each time up to the max, with up to half taken off at random.
 *
 * @param retry 0 for the first retry
 */
function backoffDelay(retries: ClashAPIRetries, retry: number) {
	const delay = Math.min(retries.baseDelay * 2 ** retry, retries.maxDelay);
	return delay / 2 + (Math.random() * delay) / 2;
}

function toClashError(path: string, error: HTTPError) {
	if (error.status === 0) {
		return new ClashAPIError(`Request to "${path}" failed: ${error.message}`, 0);
	}

	const { reason, message } = ErrorBodySchema.safeParse(error.body).data ?? {};

	// Without a body, fall back to why the request failed
	const details = error.body === undefined ? error.message : [reason, message].filter(Boolean).join(': ');
	const errorMessage = `Request to "${path}" failed with ${error.status}${details ? ` (${details})` : ''}`;

	switch (error.status) {
		case 404:
			return new ClashNotFoundError(errorMessage, reason);
		case 503:
			return new ClashMaintenanceError(errorMessage, reason);
		default:
			return new ClashAPIError(errorMessage, error.status, reason);
	}
}

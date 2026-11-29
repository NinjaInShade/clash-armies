import { setTimeout } from 'node:timers/promises';
import { YOUTUBE_API_KEY } from '$app/env/private';
import z from 'zod';
import { logger, type Logger } from '#server/logger.ts';
import { RequestLimiter } from '#server/RequestLimiter.ts';
import { HTTPApi, HTTPError } from '#shared/http.ts';
import { SECOND } from '#shared/utils.ts';

export type YouTubeAPISettings = {
	/**
	 * YouTube Data API v3 key.
	 *
	 * @default `YOUTUBE_API_KEY` environment variable
	 */
	key?: string;
	/** Delay before the first retry (in milliseconds), doubling each retry - mainly for tests */
	retryDelay?: number;
};

/** Counts since the client was created (i.e. since the server started), for monitoring */
export type YouTubeAPIStats = {
	since: Date;
	sent: number;
	/** Quota units used today (YouTube's day, which resets at midnight Pacific time) */
	quotaToday: number;
	/** Failed requests by status */
	failures: Record<number, number>;
	lastFailure: { at: Date; message: string } | null;
};

export type YouTubeChannel = {
	id: string;
	/** Without the @ (null if it has none) */
	handle: string | null;
	title: string;
	thumbnailUrl: string | null;
	uploadsPlaylistId: string;
};

export type YouTubePlaylistItem = {
	videoId: string;
	/** Null while it isn't public yet (e.g. a scheduled video) */
	publishedAt: Date | null;
};

export type YouTubeVideo = {
	id: string;
	channelId: string;
	title: string;
	description: string;
	publishedAt: Date;
	durationSec: number;
	/** 0 when hidden */
	viewCount: number;
};

const API_BASE = 'https://www.googleapis.com/youtube/v3';

/** Most IDs `channels` and `videos` take at once, and most results per page */
export const MAX_PAGE_SIZE = 50;

/** Comfortably within YouTube's limits */
const LIMITS = { maxConcurrent: 2, maxPerSecond: 5 };

const REQUEST_TIMEOUT = SECOND * 15;
const MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY = SECOND * 2;
const DEFAULT_RETRY_MAX_DELAY = SECOND * 30;

/** Statuses worth retrying, as they're likely to pass (0 means no response, e.g. a timeout) */
const RETRY_STATUSES = new Set([0, 500, 502, 503, 504]);

/**
 * The daily quota of a project (10,000 units), with some kept back so a slow day can't use it all up.
 *
 * Every request used costs 1 unit, so a run normally costs well under 100.
 */
const QUOTA_BUDGET = 9_000;

const YOUTUBE_DURATION_SECS_REGEX = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

const errorBodySchema = z.object({
	error: z.object({ message: z.string().optional(), errors: z.array(z.object({ reason: z.string().optional() })).optional() }),
});

const thumbnailSchema = z.object({ url: z.string() }).optional();

const channelSchema = z
	.object({
		id: z.string(),
		snippet: z.object({
			title: z.string(),
			customUrl: z.string().optional(),
			thumbnails: z.object({ default: thumbnailSchema, medium: thumbnailSchema }).optional(),
		}),
		contentDetails: z.object({ relatedPlaylists: z.object({ uploads: z.string() }) }),
	})
	.transform((channel) => {
		return {
			id: channel.id,
			handle: channel.snippet.customUrl?.replace(/^@/, '') ?? null,
			title: channel.snippet.title,
			thumbnailUrl: channel.snippet.thumbnails?.default?.url ?? channel.snippet.thumbnails?.medium?.url ?? null,
			uploadsPlaylistId: channel.contentDetails.relatedPlaylists.uploads,
		};
	}) satisfies z.ZodType<YouTubeChannel>;
const channelsResponseSchema = z.object({ items: z.array(channelSchema).default([]) });

const playlistItemSchema = z.object({ contentDetails: z.object({ videoId: z.string(), videoPublishedAt: z.coerce.date().optional() }) }).transform((item) => {
	return {
		videoId: item.contentDetails.videoId,
		publishedAt: item.contentDetails.videoPublishedAt ?? null,
	};
}) satisfies z.ZodType<YouTubePlaylistItem>;
const playlistItemsResponseSchema = z.object({ items: z.array(playlistItemSchema).default([]), nextPageToken: z.string().optional() });

const videoSchema = z
	.object({
		id: z.string(),
		snippet: z.object({ channelId: z.string(), title: z.string(), description: z.string().default(''), publishedAt: z.coerce.date() }),
		contentDetails: z.object({ duration: z.string() }),
		statistics: z.object({ viewCount: z.coerce.number().int().optional() }).optional(),
	})
	.transform((video) => {
		return {
			id: video.id,
			channelId: video.snippet.channelId,
			title: video.snippet.title,
			description: video.snippet.description,
			publishedAt: video.snippet.publishedAt,
			durationSec: parseDuration(video.contentDetails.duration),
			viewCount: video.statistics?.viewCount ?? 0,
		};
	}) satisfies z.ZodType<YouTubeVideo>;
const videosResponseSchema = z.object({ items: z.array(videoSchema).default([]) });

/**
 * Client for the YouTube Data API v3 (https://developers.google.com/youtube/v3), used to find army links in videos for guides.
 */
export class YouTubeAPI {
	private log: Logger;

	private http: HTTPApi;
	private limiter: RequestLimiter;
	private retryDelay: number;

	private key?: string;

	/** Pacific time day the quota count is for */
	private quotaDay = quotaDayOf(new Date());

	private _stats: YouTubeAPIStats = { since: new Date(), sent: 0, quotaToday: 0, failures: {}, lastFailure: null };

	private disposeController = new AbortController();

	constructor(settings: YouTubeAPISettings = {}) {
		this.log = logger('clash-armies:youtube-api');

		this.http = new HTTPApi({ logErrors: false, timeout: REQUEST_TIMEOUT });
		this.limiter = new RequestLimiter(LIMITS);
		this.retryDelay = settings.retryDelay ?? DEFAULT_RETRY_DELAY;

		this.key = settings.key ?? YOUTUBE_API_KEY;
	}

	/** Whether a key is set, without which nothing is requested */
	public get hasKey() {
		return Boolean(this.key);
	}

	public get stats(): YouTubeAPIStats {
		this.rollQuotaDay();
		return structuredClone(this._stats);
	}

	/** Channels by ID (up to {@link MAX_PAGE_SIZE}), leaving out any that don't exist */
	public async getChannels(ids: string[]): Promise<YouTubeChannel[]> {
		const params = { part: 'snippet,contentDetails', id: ids.join(','), maxResults: String(MAX_PAGE_SIZE) };
		const { items } = await this.request('channels', params, channelsResponseSchema);
		return items;
	}

	/** A channel by its handle (with or without the @), or null if there's none */
	public async getChannelByHandle(handle: string): Promise<YouTubeChannel | null> {
		const params = { part: 'snippet,contentDetails', forHandle: handle };
		const { items } = await this.request('channels', params, channelsResponseSchema);
		return items[0] ?? null;
	}

	/**
	 * A page of a playlist (newest first for an uploads playlist).
	 *
	 * @throws {YouTubeAPIError} a 404 if the playlist doesn't exist (e.g. a channel without any uploads)
	 */
	public async getPlaylistItems(playlistId: string, pageToken?: string) {
		const params: Record<string, string> = { part: 'contentDetails', playlistId, maxResults: String(MAX_PAGE_SIZE) };
		if (pageToken) {
			params.pageToken = pageToken;
		}
		return this.request('playlistItems', params, playlistItemsResponseSchema);
	}

	/** Videos by ID (up to {@link MAX_PAGE_SIZE}), leaving out any that are gone (deleted or made private) */
	public async getVideos(ids: string[]): Promise<YouTubeVideo[]> {
		const params = { part: 'snippet,contentDetails,statistics', id: ids.join(','), maxResults: String(MAX_PAGE_SIZE) };
		const { items } = await this.request('videos', params, videosResponseSchema);
		return items;
	}

	/**
	 * Makes a GET request, validating the response against the schema given.
	 *
	 * Requests are retried if they fail.
	 *
	 * @throws {YouTubeAPIError} on a failed request, a response that doesn't match the schema, without a key, or once over the day's quota budget
	 * @throws {DOMException} an `AbortError` if disposed before it finished
	 */
	private async request<T extends z.ZodType>(endpoint: string, params: Record<string, string>, schema: T): Promise<z.output<T>> {
		if (!this.key) {
			throw new YouTubeAPIError('No YouTube API key set', 0);
		}

		// Don't accidentally allow requests to be made if we're disposed
		this.disposeController.signal.throwIfAborted();

		const query = new URLSearchParams({ ...params, key: this.key });
		const url = `${API_BASE}/${endpoint}?${query}`;

		for (let retry = 0; ; retry++) {
			try {
				const body = await this.sendOnce(endpoint, url);

				this.log.debug(`Request "${endpoint}" body:`, body);

				const result = schema.safeParse(body);
				if (!result.success) {
					this.log.error(`Unexpected response from "${endpoint}"`, result.error.issues);
					const youTubeError = new YouTubeAPIError(`Unexpected response from "${endpoint}"`, 200);
					this.recordFailure(youTubeError);
					throw youTubeError;
				}

				this.log.debug(`Request "${endpoint}" parsed body:`, body);

				return result.data;
			} catch (err: unknown) {
				if (!(err instanceof YouTubeAPIError) || !RETRY_STATUSES.has(err.status) || retry >= MAX_RETRIES) {
					throw err;
				}

				const delay = backoffDelay(this.retryDelay, DEFAULT_RETRY_MAX_DELAY, retry);
				const delayFormatted = (delay / SECOND).toFixed(1);
				const retryFormatted = retry + 1; // First retry value is 0, which reads weird
				this.log.warn(`Request "${endpoint}" failed: ${err.message} (retrying in ${delayFormatted}s [${retryFormatted}/${MAX_RETRIES}])`);

				await setTimeout(delay, undefined, { ref: false, signal: this.disposeController.signal });
			}
		}
	}

	/**
	 * Sends a single request (once the limits allow).
	 *
	 * @returns the response body.
	 */
	private async sendOnce(endpoint: string, url: string): Promise<unknown> {
		try {
			return await this.limiter.run(() => {
				this.rollQuotaDay();
				if (this._stats.quotaToday >= QUOTA_BUDGET) {
					throw new YouTubeQuotaError(`Request to "${endpoint}" not sent - today's quota budget (${QUOTA_BUDGET} units) is used up`);
				}

				this._stats.sent++;
				this._stats.quotaToday++;

				return this.http.get(url, {
					headers: {
						Accept: 'application/json',
					},
					signal: this.disposeController.signal,
				});
			});
		} catch (err: unknown) {
			// Prevent aborted in-flight requests looking like network/logic errors
			this.disposeController.signal.throwIfAborted();

			if (err instanceof HTTPError) {
				const youTubeError = toYouTubeError(endpoint, err);
				this.recordFailure(youTubeError);
				throw youTubeError;
			}
			throw err;
		}
	}

	private rollQuotaDay() {
		const day = quotaDayOf(new Date());
		if (day !== this.quotaDay) {
			this.quotaDay = day;
			this._stats.quotaToday = 0;
		}
	}

	private recordFailure(err: YouTubeAPIError) {
		this._stats.failures[err.status] = (this._stats.failures[err.status] ?? 0) + 1;
		this._stats.lastFailure = { at: new Date(), message: err.message };
	}

	public async dispose() {
		this.disposeController.abort();
		await this.limiter.dispose();
	}
}

/** Any failed request, with YouTube's reason if it gave one (e.g. "playlistNotFound") */
export class YouTubeAPIError extends Error {
	public name = 'YouTubeAPIError';
	/** HTTP status, or 0 if no response was received */
	public status: number;
	public reason?: string;

	constructor(message: string, status: number, reason?: string) {
		super(message);
		this.status = status;
		this.reason = reason;
	}
}

/** The day's quota is used up (or our budget of it), so nothing more can be requested until it resets */
export class YouTubeQuotaError extends YouTubeAPIError {
	public name = 'YouTubeQuotaError';

	constructor(message: string) {
		super(message, 403, 'quotaExceeded');
	}
}

function toYouTubeError(endpoint: string, error: HTTPError) {
	if (error.status === 0) {
		return new YouTubeAPIError(`Request to "${endpoint}" failed: ${error.message}`, 0);
	}
	const body = errorBodySchema.safeParse(error.body).data;
	const reason = body?.error.errors?.[0]?.reason;
	const message = `Request to "${endpoint}" failed with ${error.status}${body?.error.message ? ` (${body.error.message})` : ''}`;
	if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
		return new YouTubeQuotaError(message);
	}
	return new YouTubeAPIError(message, error.status, reason);
}

/** The day YouTube counts quota against (quotas reset at midnight Pacific time) */
function quotaDayOf(date: Date) {
	return date.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

/** Seconds of an ISO 8601 duration as YouTube gives them (e.g. "PT1H2M3S", or "P0D" for a live stream) */
export function parseDuration(duration: string) {
	const m = duration.match(YOUTUBE_DURATION_SECS_REGEX);
	if (!m) {
		return 0;
	}
	const [days, hours, minutes, seconds] = m.slice(1).map((part) => Number(part ?? 0));
	return ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
}

/**
 * How long to wait before a retry, doubling each time up to the max, with up to half taken off at random.
 *
 * @param retry 0 for the first retry
 */
function backoffDelay(baseDelay: number, maxDelay: number, retry: number) {
	const delay = Math.min(baseDelay * 2 ** retry, maxDelay);
	return delay / 2 + (Math.random() * delay) / 2;
}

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

const ErrorBodySchema = z.object({
	reason: z.string().optional(),
	message: z.string().optional(),
});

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
	 * Statistics for requests made - see {@link ClashAPIStats}.
	 */
	public get stats(): ClashAPIStats {
		return structuredClone(this._stats);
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

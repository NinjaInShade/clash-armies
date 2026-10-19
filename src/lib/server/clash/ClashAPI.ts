import { COC_API_TOKEN } from '$app/env/private';
import z from 'zod';
import { logger, type Logger } from '#server/logger.ts';
import { RequestLimiter, type RequestLimiterOptions } from '#server/RequestLimiter.ts';
import { HTTPApi, HTTPError } from '#shared/http.ts';
import { SECOND } from '#shared/utils.ts';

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

const API_BASE = 'https://api.clashofclans.com/v1';

const DEFAULT_LIMITS: ClashAPILimits = {
	maxConcurrent: 2,
	maxPerSecond: 20,
	requestTimeout: SECOND * 15,
};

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
	/** Controller to abort requests in-flight */
	private disposeController = new AbortController();

	constructor(settings: ClashAPISettings = {}) {
		const limits = { ...DEFAULT_LIMITS, ...settings.limits };
		this.log = logger('clash-armies:clash-api');
		this.http = new HTTPApi({ logErrors: false, timeout: limits.requestTimeout });
		this.token = settings.token ?? COC_API_TOKEN;
		this.limiter = new RequestLimiter({ maxConcurrent: limits.maxConcurrent, maxPerSecond: limits.maxPerSecond });
	}

	/**
	 * Makes a GET request, validating the response against the schema given.
	 *
	 * Requests are limited (see {@link ClashAPILimits}).
	 *
	 * @param path path after the API version, e.g. "/leaguetiers"
	 *
	 * @throws {ClashNotFoundError} on a 404
	 * @throws {ClashMaintenanceError} on a 503
	 * @throws {ClashAPIError} on any other failed request, or if the response doesn't match the schema
	 * @throws {DOMException} an `AbortError` if disposed before it finished
	 */
	public async request<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
		if (!this.token) {
			throw new ClashAPIError('No Clash of Clans API token set', 0);
		}

		// Don't accidentally allow requests to be made if we're disposed
		this.disposeController.signal.throwIfAborted();

		const body = await this.send(path);

		this.log.debug(`Request "${path}" body:`, body);

		const result = schema.safeParse(body);
		if (!result.success) {
			this.log.error(`Unexpected response from "${path}"`, result.error.issues);
			throw new ClashAPIError(`Unexpected response from "${path}"`, 200);
		}

		this.log.debug(`Request "${path}" parsed body:`, result.data);

		return result.data;
	}

	/**
	 * Sends a single request (once the limits allow).
	 *
	 * @returns the response body.
	 */
	private async send(path: string): Promise<unknown> {
		// TODO: back off on 429/5xx (429 especially as it can lock the token).
		// TODO: pause all requests on 503 (maintenance).
		try {
			return await this.limiter.run(() => {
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
				throw toClashError(path, err);
			}
			throw err;
		}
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

import { COC_API_TOKEN } from '$app/env/private';
import z from 'zod';
import { logger, type Logger } from '#server/logger.ts';
import { HTTPApi, HTTPError } from '#shared/http.ts';

export type ClashAPISettings = {
	/**
	 * Clash of Clans API token created at https://developer.clashofclans.com, whitelisted by IP.
	 *
	 * @default `COC_API_TOKEN` environment variable
	 */
	token?: string;
};

const API_BASE = 'https://api.clashofclans.com/v1';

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

	constructor(settings: ClashAPISettings = {}) {
		this.log = logger('clash-armies:clash-api');
		this.http = new HTTPApi({ logErrors: false });
		this.token = settings.token ?? COC_API_TOKEN;
	}
	/**
	 * Makes a GET request, validating the response against the schema given.
	 *
	 * @param path path after the API version, e.g. "/leaguetiers"
	 *
	 * @throws {ClashNotFoundError} on a 404
	 * @throws {ClashMaintenanceError} on a 503
	 * @throws {ClashAPIError} on any other failed request, or if the response doesn't match the schema
	 */
	public async request<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
		if (!this.token) {
			throw new ClashAPIError('No Clash of Clans API token set', 0);
		}

		let body: unknown;
		try {
			body = await this.http.get(`${API_BASE}${path}`, {
				headers: {
					Authorization: `Bearer ${this.token}`,
					Accept: 'application/json',
				},
			});
		} catch (err: unknown) {
			if (err instanceof HTTPError) {
				throw toClashError(path, err);
			}
			throw err;
		}

		this.log.debug(`Request "${path}" body:`, body);

		const result = schema.safeParse(body);
		if (!result.success) {
			this.log.error(`Unexpected response from "${path}"`, result.error.issues);
			throw new ClashAPIError(`Unexpected response from "${path}"`, 200);
		}

		this.log.debug(`Request "${path}" parsed body:`, result.data);

		return result.data;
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

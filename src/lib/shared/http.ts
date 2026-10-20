export type FetchOptions = {
	data?: unknown;
	headers?: Record<string, string>;
	/**
	 * Aborts the request, failing with a status of 0.
	 *
	 * If set, works alongside {@link HTTPApiOptions.timeout}.
	 */
	signal?: AbortSignal;
};

export type HTTPApiOptions = {
	/**
	 * Whether failed requests are logged to the console.
	 *
	 * Disabling is useful where failures are expected and handled, to not flood the logs.
	 *
	 * @default true
	 */
	logErrors?: boolean;
	/**
	 * How long a request may take (in milliseconds) before it's aborted and fails (with a status of 0).
	 *
	 * @default no timeout
	 */
	timeout?: number;
};

export type HTTPGetOptions = {
	headers?: Record<string, string>;
	/** See {@link FetchOptions.signal} */
	signal?: AbortSignal;
};

export type HTTPPostOptions = {
	/** See {@link FetchOptions.signal} */
	signal?: AbortSignal;
};

export type HTTPDeleteOptions = {
	/** See {@link FetchOptions.signal} */
	signal?: AbortSignal;
};

export type APIErrors = Record<string, string[] | undefined> | string;

export class HTTPError extends Error {
	public name = 'HTTPError';
	public status: number;
	public errors?: APIErrors;
	/** The parsed response body (if there was one) */
	public body?: unknown;

	constructor(message: string, status: number, errors?: APIErrors, body?: unknown) {
		super(message);
		this.status = status;
		this.errors = errors;
		this.body = body;
	}
}

export class HTTPApi {
	private logErrors: boolean;
	private timeout?: number;

	constructor(options: HTTPApiOptions = {}) {
		this.logErrors = options.logErrors ?? true;
		this.timeout = options.timeout;
	}

	public get<T = unknown>(url: string, options: HTTPGetOptions = {}) {
		const { headers, signal } = options;
		return this.fetch<T>(url, 'GET', { headers, signal });
	}

	public post<T = unknown>(url: string, data: unknown, options: HTTPPostOptions = {}) {
		const { signal } = options;
		return this.fetch<T>(url, 'POST', { data, signal });
	}

	public delete<T = unknown>(url: string, data: unknown, options: HTTPDeleteOptions = {}) {
		const { signal } = options;
		return this.fetch<T>(url, 'DELETE', { data, signal });
	}

	public async fetch<T = unknown>(url: string, method: string, options: FetchOptions = {}) {
		const { headers } = options;

		const signals: AbortSignal[] = [];
		if (options.signal) {
			signals.push(options.signal);
		}
		if (this.timeout !== undefined) {
			signals.push(AbortSignal.timeout(this.timeout));
		}

		const signal = signals.length ? AbortSignal.any(signals) : undefined;
		const fetchOptions: RequestInit = {
			method,
			headers: {
				'Content-Type': 'application/json',
				...headers,
			},
			body: 'data' in options ? JSON.stringify(options.data) : undefined,
			signal,
		};

		try {
			const response = await fetch(url, fetchOptions);

			let body: unknown;
			try {
				body = response.status !== 204 ? await response.json() : null;
			} catch (err) {
				if (signal?.aborted) {
					throw err;
				}

				const message = 'Failed to parse JSON response';
				throw new HTTPError(message, response.status);
			}

			if (!response.ok) {
				const message = 'API error';
				let errors: APIErrors | undefined;
				if (typeof body === 'object' && body !== null && 'errors' in body) {
					errors = body.errors as APIErrors;
				}
				throw new HTTPError(message, response.status, errors, body);
			}

			return body as T;
		} catch (err: unknown) {
			let error: HTTPError;
			if (err instanceof HTTPError) {
				error = err;
			} else {
				let message: string;
				if (err instanceof Error) {
					message = err.message;
				} else {
					message = 'Network error';
				}
				error = new HTTPError(message, 0);
			}
			if (this.logErrors) {
				console.error(`HTTP Error: ${error.status} ${error.message}`, error.errors);
			}
			throw error;
		}
	}
}

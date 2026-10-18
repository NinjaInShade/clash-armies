export type FetchOptions = {
	data?: unknown;
	headers?: Record<string, string>;
};

export type HTTPGetOptions = {
	headers?: Record<string, string>;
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
		console.error(`HTTP Error: ${status} ${message}`, errors);
	}
}

export class HTTPApi {
	public get<T = unknown>(url: string, options: HTTPGetOptions = {}) {
		const { headers } = options;
		return this.fetch<T>(url, 'GET', { headers });
	}

	public post<T = unknown>(url: string, data: unknown) {
		return this.fetch<T>(url, 'POST', { data });
	}

	public delete<T = unknown>(url: string, data: unknown) {
		return this.fetch<T>(url, 'DELETE', { data });
	}

	public async fetch<T = unknown>(url: string, method: string, options: FetchOptions = {}) {
		const { headers } = options;

		const fetchOptions: RequestInit = {
			method,
			headers: {
				'Content-Type': 'application/json',
				...headers,
			},
			body: 'data' in options ? JSON.stringify(options.data) : undefined,
		};

		try {
			const response = await fetch(url, fetchOptions);

			let body: unknown;
			try {
				body = response.status !== 204 ? await response.json() : null;
			} catch {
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
			if (err instanceof HTTPError) {
				throw err;
			}
			let message: string;
			if (err instanceof Error) {
				message = err.message;
			} else {
				message = 'Network error';
			}
			throw new HTTPError(message, 0);
		}
	}
}

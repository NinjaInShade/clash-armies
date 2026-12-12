import type { RequestEvent } from '@sveltejs/kit';
import * as vitest from 'vitest';
import type { Army } from '#models/Army.svelte.ts';
import type { Server } from '#server/api/Server.ts';
import type { SessionUser } from '#server/auth/session.ts';
import { hasAuth, requireAuth, hasRoles, requireRoles } from '#server/auth/utils.ts';
import { BANNERS } from '#shared/utils.ts';

/** A request made to a {@link mockFetch} stub */
export type FetchCall = { url: string; init?: RequestInit; startedAt: number };

/** A response to give from a {@link mockFetch} stub, or an `Error` to throw (e.g. a network error) */
export type MockResponse = Response | Error;

// NOTE: IDs are clear of rows made by migrations (e.g. the system user, see `SYSTEM_USER`)
export const USER: SessionUser = {
	id: 101,
	username: 'test',
	roles: ['user'],
	playerTag: null,
};
export const USER_2: SessionUser = {
	id: 102,
	username: 'test-2',
	roles: ['user'],
	playerTag: null,
};
export const USER_ADMIN: SessionUser = {
	id: 103,
	username: 'admin-test',
	roles: ['user', 'admin'],
	playerTag: null,
};

/**
 * Sveltekit request object shim
 */
export function createReq(user: SessionUser, server: Server) {
	const uuid = crypto.randomUUID();
	const req = {
		locals: {
			uuid,
			server,
			hasAuth: () => hasAuth(req),
			requireAuth: () => requireAuth(req),
			hasRoles: (...roles: string[]) => hasRoles(req, ...roles),
			requireRoles: (...roles: string[]) => requireRoles(req, ...roles),
			user,
			session: {
				id: '1',
				userId: user.id,
				expiresAt: new Date('2100-01-01T12:00:00'),
				fresh: false,
			},
		},
	} as unknown as RequestEvent;
	return req;
}

export async function createUsers(server: Server) {
	// Create test users
	const users = [USER, USER_2, USER_ADMIN];
	await server.db
		.insertInto('users')
		.values(users.map((user) => ({ id: user.id, username: user.username, googleId: '123' })))
		.ignore()
		.execute();
	await server.db
		.insertInto('user_roles')
		.values(users.flatMap((user) => user.roles.map((role) => ({ userId: user.id, role }))))
		.ignore()
		.execute();
}

/** Returns an army, defaulting certain fields with dummy data for convenience */
export function makeData(data: Record<string, unknown>): Record<string, unknown> {
	return { units: [], equipment: [], pets: [], tags: [], guide: null, banner: BANNERS[0], ...data };
}

export function assertArmies(actual: Army[], expected: Record<string, unknown>[]) {
	assert.lengthOf(actual, expected.length);
	for (const army of actual) {
		// Army names should be unique when testing to make the assertion easier
		const expectedArmy = expected.find((a) => a.name === army.name);
		if (!expectedArmy) {
			throw new Error(`Expected to have army "${army.name}"`);
		}
		// Assert expected data is included in actual army
		assert.containSubset(army, expectedArmy);
		// Assert lengths
		assert.lengthOf(expectedArmy.units ?? [], army.units.length);
		assert.lengthOf(expectedArmy.equipment ?? [], army.equipment.length);
		assert.lengthOf(expectedArmy.pets ?? [], army.pets.length);
		// Assert misc fields for correct type
		assert.isNumber(army.id);
		assert.instanceOf(army.createdTime, Date);
		assert.instanceOf(army.updatedTime, Date);
		assert.isString(army.username);
		assert.isNumber(army.createdBy);
		assert.isNumber(army.votes);
		assert.isNumber(army.userVote);
		assert.isBoolean(army.userBookmarked);
		assert.isBoolean(army.hasGuide);
		assert.isNumber(army.commentsCount);
	}
}

/**
 * Stubs `fetch` so no real network requests are made, answering each request with `respond`.
 *
 * Returns the requests made, which is added to as requests come in.
 */
export function mockFetch(respond: (call: FetchCall, index: number) => MockResponse | Promise<MockResponse>): FetchCall[] {
	const calls: FetchCall[] = [];

	vitest.vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
		const call = { url: String(url), init, startedAt: performance.now() };
		calls.push(call);

		const response = await respond(call, calls.length - 1);
		if (response instanceof Error) {
			throw response;
		}

		// Cloned so the same response can be given more than once
		return response.clone();
	});

	return calls;
}

/**
 * Creates a response, with a JSON `body` (or the text given, if a string).
 */
export function mockResponse(status: number, body: unknown = {}): Response {
	let text: string;
	if (typeof body === 'string') {
		text = body;
	} else {
		text = JSON.stringify(body);
	}
	return new Response(text, { status });
}

/**
 * Responds with each response given in turn, the last being repeated for any further requests.
 */
export function inSequence(responses: MockResponse[]) {
	return (_call: FetchCall, index: number) => {
		return responses[Math.min(index, responses.length - 1)];
	};
}

/**
 * Responds from `routes`, keyed by `toKey`, and a 404 for anything else.
 *
 * A route's value is the JSON body to respond with (status 200), or a {@link MockResponse}.
 */
export function byRoute(routes: Record<string, unknown>, toKey = (url: string) => url) {
	return (call: FetchCall) => {
		const route = routes[toKey(call.url)];
		if (route === undefined) {
			return mockResponse(404, { reason: 'notFound' });
		}
		if (route instanceof Response || route instanceof Error) {
			return route;
		}
		return mockResponse(200, route);
	};
}

/**
 * A (pseudo) random number generator which is repeatable from its seed. Uses the "mulberry32" generator.
 *
 * NOTE: great for fuzz tests and the like, but should not be used for any security related functions.
 */
export class SeededRandom {
	private state: number;

	constructor(seed: number) {
		this.state = seed >>> 0;
	}

	/** From 0 up to (but not including) 1, like `Math.random` */
	public next() {
		this.state = (this.state + 0x6d2b79f5) >>> 0;
		let t = this.state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}

	/** A whole number from `min` to `max` (inclusive) */
	public between(min: number, max: number) {
		return min + Math.floor(this.next() * (max - min + 1));
	}

	/** Whether something this likely (0 to 1) happens */
	public chance(probability: number) {
		return this.next() < probability;
	}

	public pick<T>(items: readonly T[]): T {
		return items[Math.floor(this.next() * items.length)];
	}

	/** Up to `max` of `items` (maybe none), in a random order */
	public some<T>(items: readonly T[], max: number): T[] {
		// Fisher-Yates shuffle (https://en.wikipedia.org/wiki/Fisher%E2%80%93Yates_shuffle)
		const shuffled = [...items];
		for (let idx = shuffled.length - 1; idx > 0; idx--) {
			const swap = this.between(0, idx);
			[shuffled[idx], shuffled[swap]] = [shuffled[swap], shuffled[idx]];
		}
		return shuffled.slice(0, this.between(0, Math.min(max, items.length)));
	}
}

/**
 * Never responds, only rejecting once the request is aborted.
 */
export function hangUntilAborted(init?: RequestInit): Promise<never> {
	if (init?.signal?.aborted) {
		return Promise.reject(init.signal.reason);
	}
	return new Promise((_resolve, reject) => {
		init?.signal?.addEventListener('abort', () => {
			reject(init.signal?.reason);
		});
	});
}

const throwsAsync = async function (fn: (...args: unknown[]) => Promise<unknown>, pattern?: string | RegExp) {
	let error: unknown;
	try {
		await fn();
	} catch (err) {
		error = err;
	}
	vitest.assert.throws(() => {
		if (error) {
			throw error;
		}
	}, pattern);
};
const assert: Omit<typeof vitest.assert, 'throwsAsync'> & { throwsAsync: typeof throwsAsync } = { ...vitest.assert, throwsAsync };
export { assert };

import { setTimeout } from 'node:timers/promises';
import { describe, it, afterEach, vi } from 'vitest';
import z from 'zod';
import { ClashAPI, ClashAPIError, ClashMaintenanceError, ClashNotFoundError, type ClashAPILimits } from '#server/clash/ClashAPI.ts';
import { assert, hangUntilAborted, inSequence, mockFetch, mockResponse, type MockResponse } from '../testutil';

const FAST_LIMITS: Partial<ClashAPILimits> = {
	maxPerSecond: 1000,
};

/**
 * Creates an API whose requests all get the response given, recording each request made.
 *
 * Stubs `fetch` so no real network requests are made.
 */
function createAPI(status: number, body: unknown, token = 'test-token') {
	const responses = [mockResponse(status, body)];
	return createSequenceAPI(responses, { token });
}

/**
 * Creates an API whose requests get each response given in turn, recording each request made.
 */
function createSequenceAPI(responses: MockResponse[], options: { token?: string; limits?: Partial<ClashAPILimits> } = {}) {
	const { token = 'test-token', limits } = options;

	const sequenceFn = inSequence(responses);
	const calls = mockFetch(sequenceFn);

	const api = new ClashAPI({ token, limits: { ...FAST_LIMITS, ...limits } });

	return { api, calls };
}

const testSchema = z.object({ name: z.string() });

afterEach(function () {
	vi.unstubAllGlobals();
});

describe('Clash API', function () {
	describe('Request', function () {
		it('should send the token and return the validated response', async function () {
			const { api, calls } = createAPI(200, { name: 'test', extra: 1 });

			const data = await api.request('/test', testSchema);
			assert.deepEqual(data, { name: 'test' });
			assert.lengthOf(calls, 1);
			assert.equal(calls[0].url, 'https://api.clashofclans.com/v1/test');
			const headers = calls[0].init?.headers as Record<string, string>;
			assert.equal(headers.Authorization, 'Bearer test-token');
		});

		it('should fail without a token', async function () {
			const { api, calls } = createAPI(200, { name: 'test' }, '');

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.lengthOf(calls, 0);
		});

		it('should throw a distinct error for not found', async function () {
			const { api } = createAPI(404, { reason: 'notFound', message: 'Not found with tag #0' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashNotFoundError);
			assert.equal(err.status, 404);
			assert.equal(err.reason, 'notFound');
			assert.include(err.message, 'Not found with tag #0');
		});

		it('should throw a distinct error for maintenance', async function () {
			const { api } = createAPI(503, { reason: 'inMaintenance' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashMaintenanceError);
			assert.equal(err.status, 503);
			assert.equal(err.reason, 'inMaintenance');
		});

		it('should throw on other failed requests, with the reason', async function () {
			const { api } = createAPI(403, { reason: 'accessDenied.invalidIp', message: 'Invalid authorization' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.notInstanceOf(err, ClashNotFoundError);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 403);
			assert.equal(err.reason, 'accessDenied.invalidIp');
		});

		it('should throw on failed requests without an error body', async function () {
			const { api } = createAPI(500, {});

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 500);
			assert.isUndefined(err.reason);
		});

		it('should throw on unexpected responses', async function () {
			const { api } = createAPI(200, { name: 1 });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 200);
			assert.include(err.message, 'Unexpected response');
		});

		it('should throw on invalid JSON', async function () {
			const { api } = createAPI(502, '<html>Bad Gateway</html>');

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 502);
		});

		it('should treat a 503 as maintenance even without a JSON body', async function () {
			const { api } = createAPI(503, '<html>Service Unavailable</html>');

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashMaintenanceError);
			assert.equal(err.status, 503);
		});

		it('should throw on network errors', async function () {
			const { api } = createSequenceAPI([new TypeError('fetch failed')]);

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 0);
			assert.include(err.message, 'fetch failed');
		});
	});

	// NOTE: the limiting itself is tested in `requestLimiter.ts`, this just tests
	// that the clash API applies it, so there is some (intentional) overlap.
	describe('Limits', function () {
		it('should limit requests in flight', async function () {
			let inFlight = 0;
			let maxInFlight = 0;
			mockFetch(async () => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await setTimeout(10);
				inFlight--;
				return mockResponse(200, { name: 'test' });
			});

			const api = new ClashAPI({ token: 'test-token', limits: { ...FAST_LIMITS, maxConcurrent: 2 } });

			const requests = Array.from({ length: 6 }, () => {
				return api.request('/test', testSchema);
			});
			await Promise.all(requests);

			assert.equal(maxInFlight, 2);
		});

		it('should abort requests that take too long, freeing their slot', async function () {
			mockFetch((call, index) => {
				if (index === 0) {
					return hangUntilAborted(call.init);
				}
				return mockResponse(200, { name: 'test' });
			});

			const api = new ClashAPI({ token: 'test-token', limits: { ...FAST_LIMITS, maxConcurrent: 1, requestTimeout: 20 } });

			const [stuck, next] = await Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);

			assert.equal(stuck.status, 'rejected');
			const err = (stuck as PromiseRejectedResult).reason;
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 0);

			assert.equal(next.status, 'fulfilled');
		});
	});

	describe('Dispose', function () {
		it('should abort requests in-flight when disposing', async function () {
			const calls = mockFetch((call) => {
				return hangUntilAborted(call.init);
			});

			const api = new ClashAPI({ token: 'test-token', limits: FAST_LIMITS });

			const request = api.request('/test', testSchema);
			await setTimeout(10);
			await api.dispose();

			const err = await request.catch((err) => err);
			assert.equal(err.name, 'AbortError');
			assert.lengthOf(calls, 1);
		});

		it('should not send requests made after disposing', async function () {
			const { api, calls } = createAPI(200, { name: 'test' });

			await api.dispose();

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.equal(err.name, 'AbortError');
			assert.lengthOf(calls, 0);
		});
	});
});

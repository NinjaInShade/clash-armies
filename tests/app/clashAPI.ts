import { setTimeout } from 'node:timers/promises';
import { describe, it, afterEach, vi } from 'vitest';
import z from 'zod';
import {
	ClashAPI,
	ClashAPIError,
	ClashMaintenanceError,
	ClashNotFoundError,
	ClashPausedError,
	type ClashAPILimits,
	type ClashAPIRetries,
} from '#server/clash/ClashAPI.ts';
import { assert, hangUntilAborted, inSequence, mockFetch, mockResponse, type MockResponse } from '../testutil';

const FAST_LIMITS: Partial<ClashAPILimits> = {
	maxPerSecond: 1000,
};

const FAST_RETRIES: Partial<ClashAPIRetries> = {
	baseDelay: 1,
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
function createSequenceAPI(
	responses: MockResponse[],
	options: { token?: string; limits?: Partial<ClashAPILimits>; retries?: Partial<ClashAPIRetries>; maintenancePause?: number } = {}
) {
	const { token = 'test-token', limits, retries, maintenancePause } = options;

	const sequenceFn = inSequence(responses);
	const calls = mockFetch(sequenceFn);

	const api = new ClashAPI({ token, limits: { ...FAST_LIMITS, ...limits }, retries: { ...FAST_RETRIES, ...retries }, maintenancePause });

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

			const api = new ClashAPI({
				token: 'test-token',
				limits: { ...FAST_LIMITS, maxConcurrent: 1, requestTimeout: 20 },
				// Otherwise the timed out request would be retried, and succeed
				retries: { maxRetries: 0 },
			});

			const [stuck, next] = await Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);

			assert.equal(stuck.status, 'rejected');
			const err = (stuck as PromiseRejectedResult).reason;
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 0);

			assert.equal(next.status, 'fulfilled');
		});
	});

	describe('Retries', function () {
		const ok = mockResponse(200, { name: 'test' });

		it('should retry network errors', async function () {
			const { api, calls } = createSequenceAPI([new TypeError('fetch failed'), ok]);

			const data = await api.request('/test', testSchema);
			assert.deepEqual(data, { name: 'test' });
			assert.lengthOf(calls, 2);
		});

		for (const status of [429, 502, 504]) {
			it(`should retry a ${status}, giving up after the max retries`, async function () {
				const { api, calls } = createSequenceAPI([mockResponse(status)], { retries: { maxRetries: 2 } });

				const err = await api.request('/test', testSchema).catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
				assert.equal(err.status, status);
				assert.lengthOf(calls, 3);
			});
		}

		for (const status of [400, 403, 404, 500, 503]) {
			it(`should not retry a ${status}`, async function () {
				const { api, calls } = createSequenceAPI([mockResponse(status), ok]);

				const err = await api.request('/test', testSchema).catch((err) => err);
				assert.instanceOf(err, ClashAPIError);
				assert.lengthOf(calls, 1);
			});
		}

		it('should not wait longer than the max delay', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(502), ok], {
				retries: { baseDelay: 10 * 1000, maxDelay: 20 },
			});

			await api.request('/test', testSchema);

			assert.lengthOf(calls, 2);

			// 10-20ms, as the delay is randomised by up to half (allowing a little give)
			const delay = calls[1].startedAt - calls[0].startedAt;
			assert.isAtLeast(delay, 9);
			assert.isBelow(delay, 100);
		});

		it('should pause every request on a 429', async function () {
			// The pause is 25-50ms, as the delay is randomised by up to half
			const { api, calls } = createSequenceAPI([mockResponse(429), ok], { retries: { baseDelay: 50 } });

			const rateLimited = api.request('/test', testSchema);
			await setTimeout(10);
			const other = api.request('/test', testSchema);
			await Promise.all([rateLimited, other]);

			assert.lengthOf(calls, 3);
			for (const call of calls.slice(1)) {
				// Allow a little give
				assert.isAtLeast(call.startedAt - calls[0].startedAt, 24);
			}
		});
	});

	describe('Maintenance', function () {
		const ok = mockResponse(200, { name: 'test' });

		it('should not send requests for a while after a maintenance response', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(503, { reason: 'inMaintenance' }), ok], { maintenancePause: 30 });

			const maintenance = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(maintenance, ClashMaintenanceError);

			const paused = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(paused, ClashMaintenanceError);
			assert.lengthOf(calls, 1);

			await setTimeout(40);
			const data = await api.request('/test', testSchema);
			assert.deepEqual(data, { name: 'test' });
			assert.lengthOf(calls, 2);
		});

		it('should not send requests queued before a maintenance response', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(503), ok], { limits: { maxConcurrent: 1 } });

			const results = await Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);
			for (const result of results) {
				assert.equal(result.status, 'rejected');
				assert.instanceOf((result as PromiseRejectedResult).reason, ClashMaintenanceError);
			}
			assert.lengthOf(calls, 1);
		});
	});

	describe('Stats', function () {
		it('should count requests sent, retries and failures by status', async function () {
			const { api } = createSequenceAPI([mockResponse(429), mockResponse(200, { name: 'test' }), mockResponse(404), mockResponse(200, { unexpected: true })]);

			await api.request('/test', testSchema);
			await api.request('/test', testSchema).catch(() => {});
			await api.request('/test', testSchema).catch(() => {});

			const { sent, retries, failures, lastFailure } = api.stats;
			assert.equal(sent, 4);
			assert.equal(retries, 1);
			assert.deepEqual(failures, { 200: 1, 404: 1, 429: 1 });
			assert.include(lastFailure?.message, 'Unexpected response');
		});

		it('should not count requests not sent', async function () {
			const { api } = createAPI(200, { name: 'test' });

			api.pause();
			await api.request('/test', testSchema).catch(() => {});

			assert.equal(api.stats.sent, 0);
			assert.deepEqual(api.stats.failures, {});
		});
	});

	describe('Pause', function () {
		const ok = mockResponse(200, { name: 'test' });

		it('should not send requests while paused, until resumed', async function () {
			const { api, calls } = createSequenceAPI([ok]);

			api.pause();
			assert.isTrue(api.paused);
			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashPausedError);
			assert.lengthOf(calls, 0);

			api.resume();
			assert.deepEqual(await api.request('/test', testSchema), { name: 'test' });
			assert.lengthOf(calls, 1);
		});

		it('should not send requests queued before pausing', async function () {
			const { api, calls } = createSequenceAPI([ok], { limits: { maxPerSecond: 10 } });

			const requests = Promise.allSettled([api.request('/test', testSchema), api.request('/test', testSchema)]);
			await setTimeout(10);
			api.pause();
			const [first, second] = await requests;

			// The first starts straight away, the second waits its turn
			assert.equal(first.status, 'fulfilled');
			assert.instanceOf((second as PromiseRejectedResult).reason, ClashPausedError);
			assert.lengthOf(calls, 1);
		});

		it('should not retry once paused', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(502), ok], { retries: { baseDelay: 20 } });

			const request = api.request('/test', testSchema);
			await setTimeout(5);
			api.pause();

			assert.instanceOf(await request.catch((err) => err), ClashPausedError);
			assert.lengthOf(calls, 1);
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

		it('should stop requests waiting to retry', async function () {
			const { api, calls } = createSequenceAPI([mockResponse(502)], { retries: { baseDelay: 10 * 1000 } });

			const request = api.request('/test', testSchema);
			await setTimeout(10);
			await api.dispose();

			const err = await request.catch((err) => err);
			assert.equal(err.name, 'AbortError');
			assert.lengthOf(calls, 1);
		});
	});
});

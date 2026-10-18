import { describe, it, afterEach, vi } from 'vitest';
import z from 'zod';
import { ClashAPI, ClashAPIError, ClashMaintenanceError, ClashNotFoundError } from '#server/clash/ClashAPI.ts';
import { assert, mockFetch, mockResponse } from '../testutil';

/**
 * Creates an API whose requests all get the response given, recording each request made.
 *
 * Stubs `fetch` so no real network requests are made.
 */
function createAPI(status: number, body: unknown, token = 'test-token') {
	const calls = mockFetch(() => {
		return mockResponse(status, body);
	});

	const api = new ClashAPI({ token });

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
			mockFetch(() => {
				return new TypeError('fetch failed');
			});

			const api = new ClashAPI({ token: 'test-token' });

			const err = await api.request('/test', testSchema).catch((err) => err);
			assert.instanceOf(err, ClashAPIError);
			assert.equal(err.status, 0);
			assert.include(err.message, 'fetch failed');
		});
	});
});

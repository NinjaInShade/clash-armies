import { setTimeout } from 'node:timers/promises';
import { describe, it } from 'vitest';
import { RequestLimiter } from '#server/RequestLimiter.ts';
import { assert } from '../testutil';

describe('Request limiter', function () {
	it('should return the result of each request', async function () {
		const limiter = new RequestLimiter({ maxConcurrent: 2, maxPerSecond: 1000 });

		const requests = [1, 2, 3].map((n) => {
			return limiter.run(async () => {
				return n * 2;
			});
		});
		const results = await Promise.all(requests);

		assert.deepEqual(results, [2, 4, 6]);
	});

	it('should limit requests in-flight', async function () {
		const limiter = new RequestLimiter({ maxConcurrent: 2, maxPerSecond: 1000 });

		let inFlight = 0;
		let maxInFlight = 0;

		const requests = Array.from({ length: 6 }, () => {
			return limiter.run(async () => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				await setTimeout(10);
				inFlight--;
			});
		});
		await Promise.all(requests);

		assert.equal(maxInFlight, 2);
	});

	it('should space out request starts', async function () {
		const limiter = new RequestLimiter({ maxConcurrent: 5, maxPerSecond: 50 });

		const startedAt: number[] = [];

		const requests = Array.from({ length: 5 }, () => {
			return limiter.run(async () => {
				startedAt.push(performance.now());
			});
		});
		await Promise.all(requests);

		const timeBetweenRequests = startedAt.slice(1).map((time, i) => {
			return time - startedAt[i];
		});
		for (const time of timeBetweenRequests) {
			// 50 per second is one every 20ms (allowing a little slack)
			assert.isAtLeast(time, 18);
		}
	});

	it('should start requests in the order given', async function () {
		const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });

		const order: number[] = [];

		const requests = [1, 2, 3, 4].map((n) => {
			return limiter.run(async () => {
				order.push(n);
			});
		});
		await Promise.all(requests);

		assert.deepEqual(order, [1, 2, 3, 4]);
	});

	it('should free the slot of a failed request', async function () {
		const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });

		const failed = limiter.run(async () => {
			throw new Error('Failed');
		});
		const next = limiter.run(async () => {
			return 'Success';
		});

		await assert.throwsAsync(async () => {
			await failed;
		}, 'Failed');
		assert.equal(await next, 'Success');
	});

	describe('onceIdle', function () {
		it('should resolve immediately when there are no requests', async function () {
			const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });
			await limiter.onceIdle();
		});

		it('should resolve after in-flight and waiting requests', async function () {
			const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });

			let finished = 0;
			for (const _ of Array.from({ length: 3 })) {
				void limiter.run(async () => {
					await setTimeout(10);
					finished++;
				});
			}

			await limiter.onceIdle();
			assert.equal(finished, 3);
		});

		it('should resolve again after more requests', async function () {
			const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });

			await limiter.run(async () => {});
			await limiter.onceIdle();

			let finished = false;
			void limiter.run(async () => {
				await setTimeout(10);
				finished = true;
			});

			await limiter.onceIdle();
			assert.isTrue(finished);
		});
	});

	describe('dispose', function () {
		it('should wait for in-flight requests', async function () {
			const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });

			let finished = false;
			const request = limiter.run(async () => {
				await setTimeout(30);
				finished = true;
				return 'Success';
			});
			await setTimeout(10);
			await limiter.dispose();

			assert.isTrue(finished);
			assert.equal(await request, 'Success');
		});

		it('should reject requests not yet started', async function () {
			const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 20 });

			let started = 0;
			const requests = Array.from({ length: 3 }, () => {
				return limiter.run(async () => {
					started++;
				});
			});
			await setTimeout(10);
			await limiter.dispose();

			// One request slot, with max one per 50ms, so two requests wait
			const results = await Promise.allSettled(requests);
			assert.deepEqual(
				results.map((result) => result.status),
				['fulfilled', 'rejected', 'rejected']
			);
			for (const result of results.slice(1)) {
				assert.equal((result as PromiseRejectedResult).reason.name, 'AbortError');
			}
			assert.equal(started, 1);

			// Slots of the rejected requests were freed, rather than it never becoming idle
			await limiter.onceIdle();
		});

		it('should reject requests run after disposing', async function () {
			const limiter = new RequestLimiter({ maxConcurrent: 1, maxPerSecond: 1000 });

			await limiter.dispose();

			const err = await limiter.run(async () => {}).catch((err) => err);
			assert.equal(err.name, 'AbortError');
		});
	});
});

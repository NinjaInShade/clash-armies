import { setTimeout } from 'node:timers/promises';
import { SECOND } from '#shared/utils.ts';

type ResolveReject = { resolve: () => void; reject: (reason: unknown) => void };

export type RequestLimiterOptions = {
	/** Maximum requests in-flight at once */
	maxConcurrent: number;
	/**
	 * Maximum requests started per second (evenly spaced out, i.e. not bursts).
	 *
	 * {@link maxConcurrent} usually applies first if there's noticeable
	 * latency, so note this option isn't a guarantee, but a maximum.
	 */
	maxPerSecond: number;
};

/**
 * Limits how many requests run at once, and how often they start.
 */
export class RequestLimiter {
	private maxConcurrent: number;
	/** Milliseconds between starts */
	private interval: number;

	/** Requests holding a slot, either in-flight or waiting for their start time */
	private active = 0;
	/** Requests waiting for a slot, resolved when given one, or rejected when disposing */
	private waiting: ResolveReject[] = [];
	/** Resolved once idle, while anything is waiting for that (see {@link onceIdle}) */
	private idle?: PromiseWithResolvers<void>;
	/** When the next request may start */
	private nextStartAt = 0;
	/** No request starts before this (see {@link pause}) */
	private pausedUntil = 0;
	/** Controller to abort waiting requests */
	private disposeController = new AbortController();

	constructor(options: RequestLimiterOptions) {
		const { maxConcurrent, maxPerSecond } = options;
		this.maxConcurrent = maxConcurrent;
		this.interval = SECOND / maxPerSecond;

		this.disposeController.signal.addEventListener(
			'abort',
			() => {
				for (const { reject } of this.waiting) {
					reject(this.disposeController.signal.reason);
				}
				this.waiting = [];
			},
			{ once: true }
		);
	}

	/**
	 * Runs the request once a slot is free and its start time is reached.
	 *
	 * Frees a slot once it resolves.
	 *
	 * @throws {DOMException} an `AbortError` if disposed before the request started
	 */
	public async run<T>(request: () => Promise<T>): Promise<T> {
		await this.acquire();
		try {
			return await request();
		} finally {
			this.release();
		}
	}

	/**
	 * Stops any requests starting, until `ms` has passed (including those already waiting).
	 *
	 * Requests in-flight aren't affected, and pausing again only ever extends the pause.
	 *
	 * @param ms how long to pause for (in milliseconds)
	 */
	public pause(ms: number) {
		this.pausedUntil = Math.max(this.pausedUntil, performance.now() + ms);
	}

	/**
	 * Resolves once no requests are in-flight or waiting to start (resolves immediately if there are none).
	 */
	public async onceIdle() {
		if (this.active === 0) {
			return Promise.resolve();
		}
		this.idle ??= Promise.withResolvers();
		await this.idle.promise;
	}

	private async acquire() {
		const { signal } = this.disposeController;

		// Don't even attempt acquisition if disposed
		signal.throwIfAborted();

		if (this.active < this.maxConcurrent) {
			this.active++;
		} else {
			// The slot is "handed over" directly by `release`, so `active` doesn't get increased
			await new Promise<void>((resolve, reject) => {
				this.waiting.push({ resolve, reject });
			});
		}

		try {
			let startAt = this.reserveStartTime();
			while (startAt > performance.now()) {
				await setTimeout(startAt - performance.now(), undefined, { ref: false, signal });

				// Paused while waiting, so take a new start time after the pause.
				if (this.pausedUntil > startAt) {
					startAt = this.reserveStartTime();
				}
			}
		} catch (err) {
			this.release();
			throw err;
		}
	}

	/**
	 * Takes the next start time, factoring in spacing due to {@link maxPerSecond} and any {@link pause}.
	 */
	private reserveStartTime() {
		const startAt = Math.max(performance.now(), this.nextStartAt, this.pausedUntil);
		this.nextStartAt = startAt + this.interval;
		return startAt;
	}

	private release() {
		const next = this.waiting.shift();
		if (next) {
			next.resolve();
			return;
		}

		this.active--;
		if (this.active === 0) {
			this.idle?.resolve();
			this.idle = undefined;
		}
	}

	/**
	 * Dispose the limiter:
	 * - Requests not yet started throw
	 * - Requests in-flight are waited for
	 *
	 * NOTE: because in-flight requests aren't cancelled, callers should be cautious of long-running requests and consider timeouts.
	 */
	public async dispose() {
		// Abort requests that haven't yet started,
		// causing them to be rejected (see constructor).
		this.disposeController.abort();

		// Wait for requests in-flight to resolve
		await this.onceIdle();
	}
}

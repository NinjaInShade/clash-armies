import type { RequestEvent } from '@sveltejs/kit';
import { ArmyModel, type Army } from '#models/Army.svelte.ts';
import type { Server } from '#server/api/Server.ts';
import { logger, type Logger } from '#server/logger.ts';
import type { OgTemplate } from '#server/og/render.ts';
import { formatBytes } from '#shared/format.ts';
import { MiB, MINUTE, SECOND, formatDuration, MIN_RANKED_TOWN_HALL } from '#shared/utils.ts';

/** A rendered image with the version it's of (see {@link OgImageAPI}) */
export type OgImage = {
	version: string;
	data: Buffer<ArrayBuffer>;
	/** Whether the requested version is the current one (useful to know for caching purposes) */
	current: boolean;
};

type CachedImage = Pick<OgImage, 'version' | 'data'> & {
	/** Order its render started in (see {@link OgImageAPI.store}) */
	renderId: number;
};

/** Part of every image's version, bumped when templates change, so crawlers and browsers fetch redesigned images */
const TEMPLATE_VERSION = 1;

/**
 * How long a response of the current version can be cached.
 *
 * The URL will change if the version changes, so this value can safely be quite high.
 */
const CURRENT_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days

/** How long a response for a stale, unknown or missing version can be cached, as it's not what its URL says */
const STALE_MAX_AGE_SECONDS = 60 * 60; // 1 hour
const STALE_WHILE_REVALIDATE_SECONDS = 24 * 60 * 60; // 1 day

/** How long the default image can be cached when it's shown in place of an image that failed to render, so it's soon tried again */
const FALLBACK_MAX_AGE_SECONDS = 5 * 60; // 5 minutes

/** How many seconds browser should retry an image after a 503 (i.e. render queue is full) */
const BUSY_RETRY_AFTER_SECONDS = 30;

/** Maximum size of rendered images kept in-memory (they're ~150 KiB each, so ~435 of them) */
const MAX_CACHE_BYTES = MiB * 64;

/**
 * How long a render can take before it's given up on (so one that hangs can't hold up every other).
 *
 * Very broadly, depending on CPU, renders take ~10-250ms, so this is pretty generous.
 */
const RENDER_TIMEOUT_MS = SECOND * 10;

/** How long an image can expect to wait for those queued before it, past which requests are turned away (503) rather than queued */
const MAX_RENDER_WAIT_MS = SECOND * 5;

/** Initial estimate of how long a render is expected to take until some have been timed (on the slow side) */
const INITIAL_RENDER_ESTIMATE_MS = 150;
/** How much each render's time moves the estimate (see {@link OgImageAPI.renderEstimateMs}) */
const RENDER_ESTIMATE_WEIGHT = 0.2;

/** Turned away requests are summed up in a log at most this often, as there could be a lot of them at once */
const BUSY_LOG_INTERVAL_MS = MINUTE;

/** Number of live meta armies shown on a town hall's image */
const TOWN_HALL_ARMIES = 3;

export class OgImageTooBusyError extends Error {}

/** An image failed to load or render (and has been logged) */
export class OgImageRenderError extends Error {}

/**
 * Social preview (Open Graph) images API (what social media sites show for a link to the site).
 *
 * NOTE: `#server/og/*` is imported lazily, so the renderer and its templates only load once an image is rendered (e.g. never in tests).
 */
export class OgImageAPI {
	private server: Server;
	private log: Logger;

	/** LRU first */
	private cache = new Map<string, CachedImage>();
	private cacheBytes = 0;

	/** Renders in-progress (or queued), by key and version */
	private rendering = new Map<string, Promise<Buffer<ArrayBuffer>>>();
	private renders = 0;

	private renderQueue: Promise<unknown> = Promise.resolve();
	/** Renders loading or queued, including the one rendering */
	private queued = 0;
	/** Moving average of how long renders take, to know how long a new one would wait */
	private renderEstimateMs = INITIAL_RENDER_ESTIMATE_MS;

	private turnedAway = 0;
	private turnedAwayLoggedAt = 0;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:og-image');
	}

	/** Path of an army's image, versioned to promote caching */
	public armyImagePath(army: Pick<Army, 'id' | 'source' | 'updatedTime' | 'votes'>) {
		return `/og/armies/${army.id}.jpg?v=${this.armyVersion(army)}`;
	}

	/** Path of a live meta town hall's image, versioned to promote caching, or null when it has no listed armies to show */
	public townHallImagePath(townHall: number) {
		if (!this.server.liveMeta.summary.townHalls.includes(townHall)) {
			return null;
		}
		return `/og/meta/town-hall-${townHall}.jpg?v=${this.listingImageVersion()}`;
	}

	/** Path of the site's default image (for pages without their own), versioned to promote caching */
	public defaultImagePath() {
		return `/og/default.jpg?v=${this.listingImageVersion()}`;
	}

	/** An army's image (null if no such army exists) */
	public async getArmyImage(req: RequestEvent, id: number, requestedVersion: string | null): Promise<OgImage | null> {
		const key = this.armyKey(id);

		// Fast path
		const rendered = this.getCached(key, requestedVersion);
		if (rendered) {
			return rendered;
		}

		const army = await this.server.army.getArmy(req, id);
		if (!army) {
			return null;
		}
		const version = this.armyVersion(army);
		const data = await this.getOrRender(key, version, async () => {
			const { armyTemplate } = await import('#server/og/templates.ts');
			const model = new ArmyModel(this.server.gameData, army);
			const liveMeta = army.source === 'api' ? await this.server.liveMeta.getArmyStats(army.id) : null;
			return armyTemplate({ model, liveMeta });
		});
		return { version, data, current: version === requestedVersion };
	}

	/** A live meta town hall's image (null if no such town hall exists, or it has no listed armies) */
	public async getTownHallImage(req: RequestEvent, townHall: number, requestedVersion: string | null): Promise<OgImage | null> {
		if (!Number.isInteger(townHall) || townHall < MIN_RANKED_TOWN_HALL || !this.server.liveMeta.summary.townHalls.includes(townHall)) {
			return null;
		}
		const version = this.listingImageVersion();
		const key = this.townHallKey(townHall);
		const data = await this.getOrRender(key, version, async () => {
			const { townHallTemplate } = await import('#server/og/templates.ts');
			const { armies } = await this.server.liveMeta.getListing(req, { townHall, limit: TOWN_HALL_ARMIES });
			const ranked = armies.map((army) => {
				return { model: new ArmyModel(this.server.gameData, army), stats: army.listingStats };
			});
			return townHallTemplate({ townHall, armies: ranked });
		});
		return { version, data, current: version === requestedVersion };
	}

	/** The site's default image */
	public async getDefaultImage(requestedVersion: string | null): Promise<OgImage> {
		const version = this.listingImageVersion();
		const data = await this.getOrRender('default', version, async () => {
			const { siteTemplate } = await import('#server/og/templates.ts');
			const { battlesThisWeek, trackedPlayers } = this.server.liveMeta.summary;
			return siteTemplate({ battlesThisWeek, trackedPlayers });
		});
		return { version, data, current: version === requestedVersion };
	}

	/** Forgets a deleted army's image from the cache */
	public forgetArmy(id: number) {
		const key = this.armyKey(id);
		const cached = this.cache.get(key);
		if (cached) {
			this.cache.delete(key);
			this.cacheBytes -= cached.data.length;
		}
	}

	/**
	 * The response of an image route.
	 *
	 * - A plain 404 if there's no such image
	 * - A 503 if too many images are rendering
	 * - If it fails, the default image in its place, so link previews at least show something (unless `fallback` is false)
	 */
	public async respond(req: RequestEvent, getImage: () => Promise<OgImage | null>, options: { fallback?: boolean } = {}): Promise<Response> {
		const { fallback = true } = options;

		try {
			const image = await getImage();
			if (!image) {
				return ogImageNotFoundResponse();
			}
			return ogImageResponse(req, image);
		} catch (err) {
			if (err instanceof OgImageTooBusyError) {
				return ogImageBusyResponse();
			}
			// Render errors are already logged once by their render
			if (!(err instanceof OgImageRenderError)) {
				this.log.error(`Failed to get image for "${req.url.pathname}":`, err);
			}
		}

		if (fallback) {
			const image = await this.getDefaultImage(null).catch(() => null);
			if (image) {
				return ogImageResponse(req, image, { fallback: true });
			}
		}

		return ogImageErrorResponse();
	}

	/** Changes on edits (`updatedTime`), and for community armies on votes (which their image shows) */
	private armyVersion(army: Pick<Army, 'source' | 'updatedTime' | 'votes'>) {
		const updatedSecs = Math.floor(+army.updatedTime / SECOND);
		if (army.source === 'api') {
			return `${TEMPLATE_VERSION}.${updatedSecs}.${this.liveMetaVersion()}`;
		}
		return `${TEMPLATE_VERSION}.${updatedSecs}.${army.votes}`;
	}

	/** Changes every listing run, which updates live meta stats and ranks */
	private liveMetaVersion() {
		const listedAt = this.server.liveMeta.listedAt;
		if (!listedAt) {
			return 0;
		}
		return Math.floor(+listedAt / SECOND);
	}

	/** Of images showing only live meta listings, see {@link liveMetaVersion} */
	private listingImageVersion() {
		return `${TEMPLATE_VERSION}.${this.liveMetaVersion()}`;
	}

	/** A cached image, if it's of the requested version */
	private getCached(key: string, requestedVersion: string | null): OgImage | null {
		const cached = this.cache.get(key);
		if (!requestedVersion || cached?.version !== requestedVersion) {
			return null;
		}
		this.touch(key, cached);
		return { version: cached.version, data: cached.data, current: true };
	}

	private getOrRender(key: string, version: string, load: () => Promise<OgTemplate>): Promise<Buffer<ArrayBuffer>> {
		const cached = this.cache.get(key);
		if (cached?.version === version) {
			this.touch(key, cached);
			return Promise.resolve(cached.data);
		}

		const renderKey = `${key}@${version}`;
		return this.rendering.getOrInsertComputed(renderKey, () => {
			const renderId = ++this.renders;
			const rendering = this.render(key, load);
			rendering
				.then((data) => this.store(key, { version, data, renderId }))
				.catch(() => {})
				.finally(() => this.rendering.delete(renderKey));
			return rendering;
		});
	}

	/**
	 * Loads an image's template, then renders it once those before it have.
	 *
	 * @throws {OgImageTooBusyError} if it would wait too long
	 * @throws {OgImageRenderError} if it fails to load or render
	 */
	private async render(key: string, load: () => Promise<OgTemplate>): Promise<Buffer<ArrayBuffer>> {
		if (this.queued * this.renderEstimateMs > MAX_RENDER_WAIT_MS) {
			this.logTurnedAway(key);
			throw new OgImageTooBusyError(`Too many images rendering to render "${key}"`);
		}

		this.queued++;
		try {
			const t0 = performance.now();

			// Outside the queue, so its queries can't hold up other renders
			const template = await load();
			const t1 = performance.now();

			const { data, waitedMs, renderedMs } = await this.enqueue(template);

			const loadedIn = formatDuration(t1 - t0);
			const waitedFor = formatDuration(waitedMs);
			const renderedIn = formatDuration(renderedMs);
			const doneIn = formatDuration(performance.now() - t0);
			const renderedBytes = formatBytes(data.length);
			this.log.info(`Rendered "${key}" in ${doneIn} (load ${loadedIn}, queued ${waitedFor}, render ${renderedIn}), ${renderedBytes}`);

			return data;
		} catch (err) {
			if (err instanceof DOMException && err.name === 'TimeoutError') {
				this.log.error(`Gave up rendering "${key}" after ${formatDuration(RENDER_TIMEOUT_MS)}`);
			} else {
				this.log.error(`Failed to render "${key}":`, err);
			}
			throw new OgImageRenderError(`Failed to render "${key}"`, { cause: err });
		} finally {
			this.queued--;
		}
	}

	/**
	 * Renders a template once those queued before it have.
	 *
	 * Renders run one at a time, with each one running off the main thread.
	 */
	private enqueue(template: OgTemplate) {
		const queuedAt = performance.now();
		const run = this.renderQueue.then(async () => {
			const startedAt = performance.now();
			try {
				const signal = AbortSignal.timeout(RENDER_TIMEOUT_MS);
				const data = await untilAborted(signal, async () => {
					const { renderJPEG } = await import('#server/og/render.ts');
					return renderJPEG(template, signal);
				});
				const renderedAt = performance.now() - startedAt;
				return { data, waitedMs: startedAt - queuedAt, renderedMs: renderedAt };
			} finally {
				const renderedAt = performance.now() - startedAt;
				// Including failures, as a slow failure (e.g. a timeout) holds up the queue the same
				this.renderEstimateMs += (renderedAt - this.renderEstimateMs) * RENDER_ESTIMATE_WEIGHT;
			}
		});
		this.renderQueue = run.catch(() => {});
		return run;
	}

	private logTurnedAway(key: string) {
		this.turnedAway++;
		const now = performance.now();
		if (now - this.turnedAwayLoggedAt < BUSY_LOG_INTERVAL_MS) {
			return;
		}
		const estimate = formatDuration(this.renderEstimateMs);
		this.log.warn(`Too many images rendering, turned away ${this.turnedAway} (latest "${key}", ${this.queued} queued, ~${estimate} each)`);
		this.turnedAwayLoggedAt = now;
		this.turnedAway = 0;
	}

	/** Most recently used last */
	private touch(key: string, cached: CachedImage) {
		this.cache.delete(key);
		this.cache.set(key, cached);
	}

	private store(key: string, image: CachedImage) {
		const previous = this.cache.get(key);
		if (previous) {
			// Versions are worked out as their render starts, so one that started later is of a version at least as new
			if (previous.renderId > image.renderId) {
				return;
			}
			this.cache.delete(key);
			this.cacheBytes -= previous.data.length;
		}
		// Most recently used last
		this.cache.set(key, image);
		this.cacheBytes += image.data.length;

		// Clear the oldest LRU cache entries
		for (const [oldKey, old] of this.cache) {
			if (this.cacheBytes <= MAX_CACHE_BYTES) {
				break;
			}
			this.cache.delete(oldKey);
			this.cacheBytes -= old.data.length;
		}
	}

	private armyKey(armyId: number) {
		return `army:${armyId}`;
	}

	private townHallKey(level: number) {
		return `town-hall:${level}`;
	}
}

/** The response for an image, or a 304 when the requester already has it */
function ogImageResponse(req: RequestEvent, image: OgImage, options: { fallback?: boolean } = {}) {
	// NOTE: what a current version's URL serves never changes (well, minus the caveat of a template change, see `TEMPLATE_VERSION`)
	// A fallback's is distinct, so it's never mistaken for the image it's in place of
	const etag = options.fallback ? `"fallback.${image.version}"` : `"${image.version}"`;
	let cacheControl: string;
	if (options.fallback) {
		cacheControl = `public, max-age=${FALLBACK_MAX_AGE_SECONDS}`;
	} else if (image.current) {
		cacheControl = `public, max-age=${CURRENT_MAX_AGE_SECONDS}, immutable`;
	} else {
		cacheControl = `public, max-age=${STALE_MAX_AGE_SECONDS}, stale-while-revalidate=${STALE_WHILE_REVALIDATE_SECONDS}`;
	}
	const headers = { 'Content-Type': 'image/jpeg', 'Cache-Control': cacheControl, ETag: etag };

	// This lets the browser be smart about caching: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/ETag#caching_of_unchanged_resources
	if (req.request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers });
	}

	return new Response(image.data, { headers: { ...headers, 'Content-Length': String(image.data.length) } });
}

/** For when too many images are rendering (i.e. when {@link OgImageTooBusyError} occurs) */
function ogImageBusyResponse() {
	return new Response('Too many images rendering, try again shortly', {
		status: 503,
		headers: { 'Retry-After': `${BUSY_RETRY_AFTER_SECONDS}`, 'Cache-Control': 'no-store' },
	});
}

/** A plain 404, rather than the error page, which is far heavier (and no use to crawlers) */
export function ogImageNotFoundResponse() {
	return new Response('Not found', { status: 404, headers: { 'Cache-Control': `public, max-age=${STALE_MAX_AGE_SECONDS}` } });
}

/** A plain 500, for the same reason as {@link ogImageNotFoundResponse} */
function ogImageErrorResponse() {
	return new Response('Failed to render image', { status: 500, headers: { 'Cache-Control': 'no-store' } });
}

/** Settles with `fn`, or rejects as soon as `signal` aborts */
function untilAborted<T>(signal: AbortSignal, fn: () => Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const onAbort = () => {
			reject(signal.reason);
		};

		if (signal.aborted) {
			onAbort();
			return;
		}

		signal.addEventListener('abort', onAbort, { once: true });
		fn()
			.then(resolve, reject)
			.finally(() => signal.removeEventListener('abort', onAbort));
	});
}

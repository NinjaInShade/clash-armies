import type { Server } from '#server/api/Server.ts';
import { logger, type Logger } from '#server/logger.ts';
import { HOUR, encodeUnitName, type UnitPageSegment } from '#shared/utils.ts';

/**
 * How long a generated and cached sitemap is served before the next request rebuilds it.
 *
 * Armies are added continuously but crawlers re-fetch a sitemap far less
 * often than that, so there's no value in being more current than this.
 */
export const SITEMAP_TTL = 6 * HOUR;

/**
 * How long browsers/clients may reuse the sitemap response.
 *
 * Deliberately shorter than `SITEMAP_TTL` - the two caches "stack", so
 * matching them would let a crawler see a sitemap up to twice the TTL old.
 *
 * This value is fairly arbitrary, but should be a good amount less than {@link SITEMAP_TTL}.
 */
export const SITEMAP_MAX_AGE_SECONDS = HOUR / 1000;

/**
 * The sitemap protocol caps a single file at 50,000 URLs (and 50MB uncompressed).
 *
 * Going over means splitting into multiple sitemaps behind a sitemap index.
 *
 * Read more about the sitemap protocol: https://www.sitemaps.org/protocol.html
 */
const MAX_URLS = 50_000;

type SitemapURL = {
	/** Path relative to the origin, e.g. "/armies/popular" */
	path: string;
	/**
	 * Relative importance within this site, from 0.0 to 1.0.
	 *
	 * NOTE: Google ignores this entirely, but it's kept because it doesn't
	 * add much cost and other crawlers/tools may still find it relevant.
	 */
	priority: number;
	lastmod?: Date;
};

type SitemapCache = {
	xml: string;
	generatedAt: number;
};

type StaticPage = {
	path: string;
	priority: number;
	/** Which armies the page's content tracks the latest change of, if any (community or live meta) */
	tracks?: 'armies' | 'meta';
};

/** An army with a page, with what its sitemap entries need */
type SitemapArmy = {
	id: number;
	townHall: number;
	updatedTime: Date | null;
};

/** Most recent army change (overall and per town hall) */
type LastModsArmy = {
	all?: Date;
	byTownHall: Map<number, Date>;
};

/** What an army list section (`/armies` or `/meta`) has list pages for */
type Listings = {
	/** Priorities of the town hall and unit pages (see {@link SitemapURL.priority}) */
	priority: { townHall: number; unit: number };
	townHalls: readonly number[];
	/** Unit slugs, by unit page segment (e.g. `troops` for `/armies/troops/{slug}`) */
	units: Record<UnitPageSegment, readonly string[]>;
};

/**
 * Pages that always exist, independent of game data or user content.
 *
 * Some pages are deliberately excluded.
 * - pages such as `/admin`, `/login`, `/armies/edit/*` are private or add no search value
 * - various pages are excluded (e.g. `/create`) since they are deprecated and just redirect to new canonical locations
 * - `/roadmap`: placeholder page with no real content yet (TBD what to do with this...)
 */
const STATIC_PAGES: StaticPage[] = [
	{ path: '/', priority: 1, tracks: 'armies' },
	{ path: '/armies/popular', priority: 0.9, tracks: 'armies' },
	{ path: '/armies', priority: 0.9, tracks: 'armies' },
	{ path: '/armies/browse', priority: 0.8 },
	{ path: '/armies/town-halls', priority: 0.8 },
	{ path: '/meta/town-halls', priority: 0.7, tracks: 'meta' },
	{ path: '/meta/browse', priority: 0.7, tracks: 'meta' },
	{ path: '/army-builder', priority: 0.8 },
	{ path: '/changelog', priority: 0.3 },
];

/**
 * Generates and caches `/sitemap.xml`.
 *
 * The sitemap is built from the database and game data rather than being a static file, since
 * majority of (army) pages are dynamic and change every time someone creates or edits an army.
 */
export class SitemapAPI {
	public log: Logger;

	private server: Server;

	private cache: SitemapCache | null = null;
	/**
	 * Shared promise for an in-progress build.
	 *
	 * This is to prevent multiple requests arriving after TTL expiration
	 * and each kicking off separate re-generations of the sitemap.
	 */
	private building: Promise<string> | null = null;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:sitemap');
	}

	public async init() {
		// Warm the cache immediately so the first request doesn't wait.
		// Also has the added benefit of a broken sitemap logging an obvious error immediately on deploy.
		try {
			await this.getSitemap();
		} catch (err) {
			this.log.error('Failed generating sitemap on startup:', err);
		}
	}

	/**
	 * Clears the cached sitemap so the next request rebuilds it.
	 *
	 * Exists mainly for tests, but also in the future something may
	 * want to immediately force an invalidation of the cache.
	 */
	public invalidate() {
		this.cache = null;
	}

	public async getSitemap(): Promise<string> {
		if (this.cache && Date.now() - this.cache.generatedAt < SITEMAP_TTL) {
			return this.cache.xml;
		}
		this.building ??= this.rebuild();
		return this.building;
	}

	private async rebuild(): Promise<string> {
		const stale = this.cache;
		try {
			const xml = await this.build();
			this.cache = { xml, generatedAt: Date.now() };
			return xml;
		} catch (err) {
			if (stale) {
				// Serving a slightly stale sitemap beats serving an error
				this.log.error('Failed regenerating sitemap, serving stale copy:', err);
				return stale.xml;
			}
			throw err;
		} finally {
			this.building = null;
		}
	}

	private async build(): Promise<string> {
		const t0 = performance.now();

		// Retired API armies keep their page, but are left out, as they're no longer part of the meta
		const [communityArmies, metaArmies] = await Promise.all([this.getCommunityArmies(), this.server.liveMeta.getListedArmies()]);
		const communityLastMods = this.getLastMods(communityArmies);
		const metaLastMods = this.getLastMods(metaArmies);

		const urls: SitemapURL[] = [
			...this.getStaticPageURLs({ armies: communityLastMods.all, meta: metaLastMods.all }),
			...this.getListPageURLs('/armies', this.getCommunityListings(), communityLastMods),
			...this.getListPageURLs('/meta', this.getLiveMetaListings(), metaLastMods),
			...this.getArmyPageURLs(communityArmies),
			...this.getArmyPageURLs(metaArmies),
			...(await this.getProfileURLs()),
		];

		if (urls.length > MAX_URLS) {
			// TODO: surface this more visibly (e.g. admin page or notification)
			this.log.error(`Sitemap has ${urls.length} URLs, over the ${MAX_URLS} limit - time to split into a sitemap index`);
		}

		const xml = this.render(urls);

		const t1 = performance.now();
		const duration = Math.ceil(t1 - t0);
		this.log.info(`Generated sitemap with ${urls.length} URLs in ${duration}ms`);

		return xml;
	}

	private getStaticPageURLs(lastMods: Record<NonNullable<StaticPage['tracks']>, Date | undefined>): SitemapURL[] {
		return STATIC_PAGES.map(({ path, priority, tracks }) => ({ path, priority, lastmod: tracks ? lastMods[tracks] : undefined }));
	}

	/**
	 * Community army list pages exist for every town hall and unit, even those without armies.
	 */
	private getCommunityListings(): Listings {
		const { index } = this.server.gameData;
		return {
			priority: { townHall: 0.7, unit: 0.6 },
			townHalls: index.townHalls.levels,
			units: {
				troops: index.troops.slugs,
				spells: index.spells.slugs,
				sieges: index.sieges.slugs,
				heroes: index.heroes.slugs,
				pets: index.pets.slugs,
				equipment: index.equipment.slugs,
			},
		};
	}

	/**
	 * Live meta list pages, only for town halls and units with listed armies, as the rest are empty.
	 */
	private getLiveMetaListings(): Listings {
		const { townHalls, used } = this.server.liveMeta.summary;
		return {
			priority: { townHall: 0.8, unit: 0.6 },
			townHalls,
			units: {
				troops: used.troops.map(encodeUnitName),
				spells: used.spells.map(encodeUnitName),
				sieges: used.sieges.map(encodeUnitName),
				heroes: used.heroes.map(encodeUnitName),
				pets: used.pets.map(encodeUnitName),
				equipment: used.equipment.map(encodeUnitName),
			},
		};
	}

	private async getCommunityArmies(): Promise<SitemapArmy[]> {
		// Deliberately not `getArmies` - that queries the full army data (units, guides, comments,
		// metrics, etc...) for every row, where all a sitemap needs is the id and when it last changed.
		return this.server.db.selectFrom('armies').where('source', '=', 'user').select(['id', 'townHall', 'updatedTime']).orderBy('id').execute();
	}

	/**
	 * Profile pages, for users who have created at least one community army (so never the system user, see `SYSTEM_USER`).
	 *
	 * NOTE: these URLs are keyed on the username, which users can change, and nothing redirects the
	 * old one - renames will therefore 404 URLs that have already been indexed. TODO: improve this.
	 */
	private async getProfileURLs() {
		const profiles = await this.server.db
			.selectFrom('users as u')
			.innerJoin('armies as a', 'a.createdBy', 'u.id')
			.where('a.source', '=', 'user')
			.groupBy('u.id')
			.select((eb) => ['u.username', eb.fn.max('a.updatedTime').as('lastmod')])
			.orderBy('u.id')
			.execute();

		return profiles.map((profile) => {
			return {
				path: `/users/${encodeURIComponent(profile.username)}`,
				priority: 0.4,
				lastmod: profile.lastmod ?? undefined,
			};
		});
	}

	/**
	 * Most recent change of the given armies, overall and per town hall.
	 */
	private getLastMods(armies: SitemapArmy[]): LastModsArmy {
		const lastMods: LastModsArmy = { byTownHall: new Map() };
		for (const { townHall, updatedTime } of armies) {
			if (!updatedTime) {
				continue;
			}
			const townHallLastMod = lastMods.byTownHall.get(townHall);
			if (!townHallLastMod || updatedTime > townHallLastMod) {
				lastMods.byTownHall.set(townHall, updatedTime);
			}
			if (!lastMods.all || updatedTime > lastMods.all) {
				lastMods.all = updatedTime;
			}
		}
		return lastMods;
	}

	/**
	 * Army list "index" pages of a section (`/armies` or `/meta`), for each of its town halls and units.
	 *
	 * Town hall pages only list that town hall's armies, so use its own last change.
	 */
	private getListPageURLs(prefix: '/armies' | '/meta', listings: Listings, lastMods: LastModsArmy): SitemapURL[] {
		const urls: SitemapURL[] = [];
		for (const townHall of listings.townHalls) {
			urls.push({ path: `${prefix}/town-hall-${townHall}`, priority: listings.priority.townHall, lastmod: lastMods.byTownHall.get(townHall) });
		}
		for (const [segment, slugs] of Object.entries(listings.units)) {
			for (const slug of slugs) {
				urls.push({ path: `${prefix}/${segment}/${slug}`, priority: listings.priority.unit, lastmod: lastMods.all });
			}
		}
		return urls;
	}

	private getArmyPageURLs(armies: SitemapArmy[]): SitemapURL[] {
		return armies.map((army) => ({ path: `/armies/${army.id}`, priority: 0.5, lastmod: army.updatedTime ?? undefined }));
	}

	private render(urls: SitemapURL[]): string {
		const origin = 'https://clasharmies.com';

		const entries = urls.map((url) => {
			const tags = [`\t\t<loc>${escapeXML(`${origin}${url.path}`)}</loc>`];
			if (url.lastmod) {
				tags.push(`\t\t<lastmod>${url.lastmod.toISOString()}</lastmod>`);
			}
			tags.push(`\t\t<priority>${url.priority.toFixed(1)}</priority>`);
			return `\t<url>\n${tags.join('\n')}\n\t</url>`;
		});

		return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.join('\n')}\n</urlset>\n`;
	}
}

function escapeXML(value: string) {
	return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
}

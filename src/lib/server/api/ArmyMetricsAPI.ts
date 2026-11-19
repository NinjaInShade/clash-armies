import { VISITOR_ID_SECRET } from '$app/env/private';
import type { RequestEvent } from '@sveltejs/kit';
import { sign, unsign } from 'cookie-signature';
import z from 'zod';
import type { Server } from '#server/api/Server.ts';
import { helpers } from '#server/db.ts';
import { logger, type Logger } from '#server/logger.ts';
import { overridesOf, parseOverrides } from '#server/settingsStore.ts';
import { KNOWN_BOT_UAS } from '#server/utils.ts';
import { pluralize } from '#shared/format.ts';
import { HOUR, DAY, PAGE_VIEW_METRIC, COPY_LINK_CLICK_METRIC, OPEN_LINK_CLICK_METRIC } from '#shared/utils.ts';

export type MetricWeights = {
	vote: number;
	pageView: number;
	copyLinkClick: number;
	openLinkClick: number;
};

type ArmyMetric = {
	id: number;
	armyId: number;
	name: string;
	value: number;
};
type ArmyMetricEvent = {
	id: number;
	visitorUUID: string;
	armyMetricId: number;
	lastSeen: Date;
};

type ArmyMetricsAPIOptions = {
	/**
	 * Force the minimum time before metric acceptance to be this.
	 * NOTE: this should only be used for testing purposes.
	 * NOTE: old event purging still uses `METRIC_MIN_AGE_HOURS`, so this option does not extend to that functionality.
	 */
	metricsMinAgeMs?: number;
};

const VISITOR_COOKIE_NAME = 'visitor_id';

/**
 * Weights without any changes.
 */
export const DEFAULT_METRIC_WEIGHTS: Readonly<MetricWeights> = Object.freeze({
	vote: 50,
	pageView: 1,
	copyLinkClick: 5,
	openLinkClick: 5,
});

/**
 * Minimum hours since a visitor's last event of a metric before another counts, by metric name.
 *
 * NOTE: votes aren't here, as they're recorded separately (see `army_votes`).
 */
const METRIC_MIN_AGE_HOURS: Record<string, number> = {
	[PAGE_VIEW_METRIC]: 12,
	[COPY_LINK_CLICK_METRIC]: 1,
	[OPEN_LINK_CLICK_METRIC]: 1,
};

const metricWeightsSchema = z.object({
	vote: z.number(),
	pageView: z.number(),
	copyLinkClick: z.number(),
	openLinkClick: z.number(),
});

export class ArmyMetricsAPI {
	public log: Logger;

	private server: Server;
	private visitorIdSecret: string;
	private metricsMinAgeMsOverride?: number;
	/**
	 * Current metric weight values.
	 *
	 * Populated on server startup.
	 *
	 * Only ever updated via {@link updateMetricWeights} (which is currently only accessible to admins).
	 */
	private _metricWeights?: MetricWeights;

	constructor(server: Server, options: ArmyMetricsAPIOptions = {}) {
		this.server = server;
		this.visitorIdSecret = VISITOR_ID_SECRET;
		this.log = logger('clash-armies:metrics');

		if (typeof options.metricsMinAgeMs === 'number') {
			this.metricsMinAgeMsOverride = options.metricsMinAgeMs;
		}
	}

	public async init() {
		const saved = await this.server.settingsStore.get('metricWeights');
		const overrides = parseOverrides(saved?.value, metricWeightsSchema.shape, 'metric weights');
		this._metricWeights = { ...DEFAULT_METRIC_WEIGHTS, ...overrides };
	}

	public async dispose() {
		//
	}

	public get metricWeights() {
		if (!this._metricWeights) {
			throw new Error('Missing metric weights?');
		}
		return this._metricWeights;
	}

	/**
	 * Update the metric weights used to rank armies.
	 */
	public async updateMetricWeights(req: RequestEvent, data: unknown) {
		const user = req.locals.requireRoles('admin');

		const weights = metricWeightsSchema.parse(data);

		// Don't save values equal to the defaults, so later default changes apply
		const overrides = overridesOf(weights, DEFAULT_METRIC_WEIGHTS);
		await this.server.settingsStore.set('metricWeights', overrides, user.id);

		this._metricWeights = weights;

		return weights;
	}

	public async reportPageView(req: RequestEvent, armyId: number) {
		await this.handleMetricEvent(req, armyId, PAGE_VIEW_METRIC);
	}

	public async reportCopyLinkClick(req: RequestEvent, armyId: number) {
		await this.handleMetricEvent(req, armyId, COPY_LINK_CLICK_METRIC);
	}

	public async reportOpenLinkClick(req: RequestEvent, armyId: number) {
		await this.handleMetricEvent(req, armyId, OPEN_LINK_CLICK_METRIC);
	}

	public async requestMiddleware(req: RequestEvent) {
		// Only set cookies for GET/OPTIONS.
		// Just another best-effort guard against bots/malicious requests.
		const method = req.request.method;
		if (method !== 'GET' && method !== 'OPTIONS') {
			return;
		}

		// Don't set if visitor already has a UUID
		if (this.getVisitorId(req)) {
			return;
		}

		const visitorId = crypto.randomUUID();
		this.setVisitorId(req, visitorId);
	}

	public async purgeOldEvents() {
		const start = Date.now();
		this.log.info('Deleting old army metric events...');

		// Delete stale rows but ensure you never delete rows that haven't yet reached their
		// "acceptance" age, otherwise you would allow more events to be reported than what's allowed.
		// Example: page view counts once every 12 hours, if we delete events <= 1 hour old, 12x as many page view metrics could be accepted...
		const maxAgeHours = Math.max(...Object.values(METRIC_MIN_AGE_HOURS));

		const deleteResult = await this.server.db
			.deleteFrom('army_metric_events')
			.where('lastSeen', '<', helpers.ago(`${maxAgeHours + 1} HOUR`))
			.executeTakeFirst();
		const deletedRows = Number(deleteResult.numDeletedRows);

		const duration = Date.now() - start;
		const pluralized = pluralize(deletedRows, 'event');
		this.log.info(`Deleted ${deletedRows} old army metric ${pluralized} in ${duration}ms`);
	}

	private async handleMetricEvent(req: RequestEvent, armyId: number, metricName: string) {
		if (!this.shouldReportMetric(req)) {
			this.log.warn('Not reporting metric', { requestId: req.locals.uuid });
			return;
		}

		const visitorUUID = this.validateVisitorId(req);
		if (!visitorUUID) {
			this.deleteVisitorId(req);
			throw new Error('Invalid visitor ID');
		}

		const now = new Date();
		const minAgeMs = this.metricsMinAgeMsOverride ?? requireMinAgeHours(metricName) * HOUR;

		const metricId = await this.getArmyMetricId(armyId, metricName);
		const metricEvent = await this.getArmyMetricEvent(visitorUUID, metricId);

		if (!metricEvent || +now - +metricEvent.lastSeen > minAgeMs) {
			await this.server.db.transaction().execute(async (tx) => {
				await tx
					.updateTable('army_metrics')
					.where('id', '=', metricId)
					.set((eb) => ({ value: eb('value', '+', 1) }))
					.execute();

				const metricEvent = { visitorUUID, armyMetricId: metricId, lastSeen: now };
				await helpers.upsert(tx, 'army_metric_events', metricEvent);
			});
		} else {
			// Event is repeat or spam, ignore
		}
	}

	private async getArmyMetricId(armyId: number, metricName: string) {
		const army = await this.server.db.selectFrom('armies').where('id', '=', armyId).select('id').executeTakeFirst();
		if (!army) {
			throw new Error('Invalid army id');
		}
		const armyMetric: ArmyMetric | undefined = await this.server.db
			.selectFrom('army_metrics')
			.where('armyId', '=', armyId)
			.where('name', '=', metricName)
			.selectAll()
			.executeTakeFirst();

		if (armyMetric) {
			return armyMetric.id;
		} else {
			const insertResult = await this.server.db.insertInto('army_metrics').values({ armyId, name: metricName }).executeTakeFirst();
			return Number(insertResult.insertId);
		}
	}

	private async getArmyMetricEvent(visitorUUID: string, armyMetricId: number) {
		const metricEvent: ArmyMetricEvent | undefined = await this.server.db
			.selectFrom('army_metric_events')
			.where('visitorUUID', '=', visitorUUID)
			.where('armyMetricId', '=', armyMetricId)
			.selectAll()
			.executeTakeFirst();
		return metricEvent;
	}

	/**
	 * Gets visitor id cookie value.
	 * NOTE: this just returns the value, but doesn't validate it's been signed by us.
	 */
	private getVisitorId(req: RequestEvent) {
		return req.cookies.get(VISITOR_COOKIE_NAME);
	}

	/**
	 * Return visitor id cookie value, ensuring it's valid for use.
	 * Will return undefined if empty, cannot be verified to have been signed by us, or not in the expected format.
	 */
	private validateVisitorId(req: RequestEvent) {
		const visitorId = this.getVisitorId(req);
		if (!visitorId) {
			return undefined;
		}

		const unsigned = unsign(visitorId, this.visitorIdSecret);
		if (!unsigned) {
			this.log.warn('Invalid visitor cookie signature:', { requestId: req.locals.uuid });
			return undefined;
		}

		if (!z.uuid().safeParse(unsigned).success) {
			return undefined;
		}

		return unsigned;
	}

	/**
	 * Sets visitor id cookie.
	 * UUID value is signed with a secret.
	 */
	private setVisitorId(req: RequestEvent, uuid: string) {
		// See https://developer.chrome.com/blog/cookie-max-age-expires/
		const maxAge = (DAY * 400) / 1000;
		const uuidSigned = sign(uuid, this.visitorIdSecret);

		req.cookies.set(VISITOR_COOKIE_NAME, uuidSigned, {
			path: '/',
			sameSite: 'strict',
			maxAge,
		});
	}

	private deleteVisitorId(req: RequestEvent) {
		req.cookies.delete(VISITOR_COOKIE_NAME, { path: '/' });
	}

	private shouldReportMetric(req: RequestEvent) {
		const ua = req.request.headers.get('User-Agent');
		if (!ua) {
			return false;
		}
		const isBotUA = KNOWN_BOT_UAS.some((bot) => ua.includes(bot));
		if (isBotUA) {
			return false;
		}
		return true;
	}
}

function requireMinAgeHours(metricName: string) {
	const hours = METRIC_MIN_AGE_HOURS[metricName];
	if (hours === undefined) {
		throw new Error(`Invalid metric "${metricName}"`);
	}
	return hours;
}

import { setImmediate } from 'node:timers/promises';
import type { RequestEvent } from '@sveltejs/kit';
import { sql } from 'kysely';
import z from 'zod';
import { ArmyModel, type Army } from '#models/Army.svelte.ts';
import type { Server } from '#server/api/Server.ts';
import { logger, type Logger } from '#server/logger.ts';
import { analyseVideoArmy, armyDifferences, armySimilarity, extractShareCodes, type VideoArmyAnalysis } from '#server/youtube/videoArmies.ts';
import { MAX_PAGE_SIZE, YouTubeAPIError, YouTubeQuotaError, type YouTubeChannel, type YouTubeVideo } from '#server/youtube/YouTubeAPI.ts';
import { generatedName, parseShareCode, resolveShareCode, type ResolvedShareCode } from '#shared/shareCode.ts';
import { DAY, HOUR, MINUTE, SECOND, formatDuration } from '#shared/utils.ts';

/** A YouTube video with an army like an army on the site, as its page shows it */
export type VideoGuide = {
	videoId: string;
	title: string;
	publishedAt: Date;
	durationSec: number;
	viewCount: number;
	/** NOTE: `avatarUrl` is served by the site (see {@link VideoGuidesAPI.getChannelAvatar} for why) */
	channel: { id: string; title: string; handle: string | null; avatarUrl: string | null };
	/** The video's army */
	shareCode: string;
	/** How similar to the army shown (0 to 1) */
	similarity: number;
	/** What the video's army has more and fewer of, and the parts it has that the army shown leaves out (see {@link armyDifferences}) */
	differences: { more: string[]; fewer: string[]; extras: string[] };
	/** Hidden by an admin (only ever included for admins) */
	hidden: boolean;
};

export type GetVideoGuidesOptions = {
	/**
	 * Whether to include those hidden by an admin (for admins, so they can show them again)
	 *
	 * @default false
	 */
	includeHidden?: boolean;
};

/** What a run did (see {@link VideoGuidesAPI.run}) */
export type VideoGuidesRun = {
	at: Date;
	durationMs: number;
	/** Channels whose uploads were listed */
	channelsScanned: number;
	/** Videos stored for the first time */
	newVideos: number;
	/** Videos whose details were fetched again */
	refreshedVideos: number;
	/** Videos deleted, as they're gone from YouTube or older than {@link WINDOW_DAYS} */
	removedVideos: number;
	/** Army links understood, and so matched against armies */
	videoArmies: number;
	/** Video army and army pairs (hidden ones included) */
	matches: number;
	/** Why the run stopped early (e.g. the quota is used up), null if it didn't */
	error: string | null;
};

/** Admin overview data */
export type VideoGuidesOverview = {
	/** Whether an API key is set, without which nothing runs */
	hasKey: boolean;
	running: boolean;
	lastRun: (Omit<VideoGuidesRun, 'at'> & { at: number }) | null;
	requests: {
		since: number;
		sent: number;
		quotaToday: number;
		failures: { status: number; count: number }[];
		lastFailure: { at: number; message: string } | null;
	};
	windowDays: number;
	minSimilarity: number;
	channels: {
		id: string;
		handle: string | null;
		title: string;
		thumbnailUrl: string | null;
		lastScannedAt: number | null;
		addedBy: string | null;
		/** Videos within the window */
		videos: number;
		/** Of those, those with army links */
		withArmies: number;
		/** Army links in those videos */
		armies: number;
		/** Of those, those shown on at least one army's page */
		shown: number;
	}[];
	/** The newest army links not shown on any army's page, and why */
	unmatched: {
		videoId: string;
		title: string;
		channelTitle: string;
		publishedAt: number;
		shareCode: string;
		/** Those it's likely for, empty when it isn't understood */
		townHalls: number[];
		name: string | null;
		bestSimilarity: number | null;
	}[];
};

type StoredChannel = { id: string; uploadsPlaylistId: string; lastScannedAt: Date | null; fetchedAt: Date | null };

/** A creator's avatar image, as served by the site */
export type ChannelAvatar = { body: Uint8Array<ArrayBuffer>; contentType: string };

/** Days of uploads kept (older ones are deleted), as guides from before then may be out of date (e.g. from balance changes) */
export const WINDOW_DAYS = 180;

/**
 * Least similarity for a video to show on an army's page.
 *
 * Armies only ever match ones with the same signature (i.e. core troops), so this is about the rest of the army.
 */
export const MIN_SIMILARITY = 0.75;

/** Stored data is refreshed after this long, as YouTube's developer policies require data to be refreshed (or deleted) within 30 days */
const REFRESH_AFTER = 25 * DAY;

// Videos this new are refreshed more often, as creators often add (or fix) links soon after uploading */
const RECENT_VIDEO_AGE = 7 * DAY;
const RECENT_REFRESH_AFTER = 6 * HOUR;

const INSERT_BATCH_SIZE = 500;

/** Largest `youtube_videos.durationSec` can store - longer ones are capped */
const MAX_DURATION_SEC = 16_777_215;
/** Largest `youtube_videos.viewCount` can store - more are capped */
const MAX_VIEW_COUNT = 4_294_967_295;

/** Channel details (title, thumbnail, etc...) are refreshed after this long */
const CHANNEL_REFRESH_AFTER = DAY;

/** How long a creator's avatar is cached */
export const AVATAR_TTL = DAY;
/** How long until we retry a creator's avatar after failing to download it */
const AVATAR_FAILURE_TTL = MINUTE * 10;
const AVATAR_TIMEOUT = SECOND * 10;
/** Avatars bigger than this aren't served (YouTube's small ones are generally a few KB, so should be safe) */
const MAX_AVATAR_BYTES = 256 * 1024;

/** How many unmatched links the admin panel shows */
const MAX_UNMATCHED_SHOWN = 50;

/** A YouTube channel URL (e.g. youtube.com/@handle or youtube.com/channel/UC...), a handle (with or without the @) or a channel ID */
const channelInputSchema = z.object({ channel: z.string().trim().min(1).max(200) });
const channelIdSchema = z.object({ id: z.string().min(1).max(24) });
const hiddenSchema = z.object({ videoId: z.string().min(1).max(11), armyId: z.number().int().positive(), hidden: z.boolean() });

const CHANNEL_ID_PATTERN = /^UC[\w-]{22}$/;
const HANDLE_PATTERN = /^@?([\w.-]{3,100})$/;

/**
 * YouTube guides API - finds army links in creators' uploads, and matches them to armies (both API and community armies).
 *
 * Every run:
 *   1) refreshes channel details (daily)
 *   2) lists each channel's new uploads (within {@link WINDOW_DAYS}), storing every video and the army links in its description
 *   3) refreshes stored videos (see {@link REFRESH_AFTER}), deleting those gone from YouTube or out of the window
 *   4) works out which town halls every video army is likely for, and matches it to every army with the same signature
 *      (town hall and core troops) at any of them, with their similarity
 *
 * Armies' pages show the videos at least {@link MIN_SIMILARITY} similar.
 */
export class VideoGuidesAPI {
	private server: Server;
	private log: Logger;

	/** The last run, null until one has finished */
	public lastRun: VideoGuidesRun | null = null;

	/** Creators' avatars by channel ID */
	private avatars = new Map<string, { avatar: Promise<ChannelAvatar | null>; expiresAt: number }>();

	/** Runs are queued one after another, to prevent overlapping runs racing to store the same videos */
	private runQueue: Promise<unknown> = Promise.resolve();
	private _running = false;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:video-guides');
	}

	public get running() {
		return this._running;
	}

	/**
	 * Scans every channel for new uploads, refreshes stored videos, then matches every video army to armies.
	 *
	 * Without an API key only matching runs (e.g. so community armies saved since still match stored videos).
	 *
	 * NOTE: waits for any run in progress first.
	 */
	public run(now = new Date()): Promise<VideoGuidesRun> {
		const run = this.runQueue.then(() => this.runOnce(now));
		this.runQueue = run.catch(() => {});
		return run;
	}

	private async runOnce(now: Date): Promise<VideoGuidesRun> {
		const t0 = performance.now();
		this._running = true;

		const run: VideoGuidesRun = {
			at: now,
			durationMs: 0,
			channelsScanned: 0,
			newVideos: 0,
			refreshedVideos: 0,
			removedVideos: 0,
			videoArmies: 0,
			matches: 0,
			error: null,
		};

		try {
			if (this.server.youtubeAPI.hasKey) {
				try {
					await this.refreshChannels(now);
					await this.scanChannels(now, run);
					await this.refreshVideos(now, run);
				} catch (err) {
					// Matching still runs on what's stored
					if (!(err instanceof YouTubeAPIError)) {
						throw err;
					}
					run.error = err.message;
					this.log.error('Failed to scan YouTube:', err);
				}
			} else {
				this.log.info('Missing YouTube API key, so skipped querying channels and videos');
			}
			await this.pruneVideos(now, run);
			await this.match(run);
		} finally {
			this._running = false;
		}

		const t1 = performance.now();
		const durationMs = t1 - t0;
		run.durationMs = durationMs;
		this.lastRun = run;

		const duration = formatDuration(durationMs);
		this.log.info(
			`YouTube guides run in ${duration}: ${run.channelsScanned} channels scanned, ${run.newVideos} new videos, ` +
				`${run.refreshedVideos} refreshed, ${run.removedVideos} removed, ${run.videoArmies} armies matched ${run.matches} times`
		);

		return run;
	}

	private async refreshChannels(now: Date) {
		const due = await this.server.db
			.selectFrom('youtube_channels')
			.where((eb) => eb.or([eb('fetchedAt', 'is', null), eb('fetchedAt', '<', new Date(+now - CHANNEL_REFRESH_AFTER))]))
			.select('id')
			.execute();

		for (let i = 0; i < due.length; i += MAX_PAGE_SIZE) {
			const ids = due.slice(i, i + MAX_PAGE_SIZE).map((row) => row.id);
			const channels = await this.server.youtubeAPI.getChannels(ids);
			for (const channel of channels) {
				await this.server.db
					.updateTable('youtube_channels')
					.where('id', '=', channel.id)
					.set({ ...channelDetails(channel), fetchedAt: now })
					.execute();
			}
			const gone = ids.filter((id) => !channels.some((channel) => channel.id === id));
			if (gone.length) {
				this.log.warn(`Removing YouTube channels that no longer exist: ${gone.join(', ')}`);
				await this.server.db.deleteFrom('youtube_channels').where('id', 'in', gone).execute();
			}
		}
	}

	private async scanChannels(now: Date, run: VideoGuidesRun) {
		const channels = await this.server.db.selectFrom('youtube_channels').select(['id', 'uploadsPlaylistId', 'lastScannedAt', 'fetchedAt']).execute();
		for (const channel of channels) {
			try {
				await this.scanChannel(channel, now, run);
			} catch (err) {
				if (!(err instanceof YouTubeAPIError) || err instanceof YouTubeQuotaError || err.status === 0 || err.status >= 500) {
					throw err;
				}
				// Only this channel's problem (e.g. a channel without uploads), so the rest carry on
				this.log.warn(`Failed to scan YouTube channel ${channel.id}: ${err.message}`);
			}
		}
	}

	private async scanChannel(channel: StoredChannel, now: Date, run: VideoGuidesRun) {
		const windowStart = new Date(+now - WINDOW_DAYS * DAY);

		const newIds: string[] = [];
		let pageToken: string | undefined;
		do {
			const page = await this.server.youtubeAPI.getPlaylistItems(channel.uploadsPlaylistId, pageToken);
			pageToken = page.nextPageToken;

			// Not public yet (e.g. a scheduled premiere) are left until they are
			const items = page.items.filter((item) => item.publishedAt !== null);
			const ids = items.map((item) => item.videoId);
			const stored = ids.length ? await this.server.db.selectFrom('youtube_videos').where('id', 'in', ids).select('id').execute() : [];
			const storedIds = new Set(stored.map((row) => row.id));

			for (const item of items) {
				if (storedIds.has(item.videoId) || item.publishedAt! < windowStart) {
					pageToken = undefined;
					break;
				}
				newIds.push(item.videoId);
			}
		} while (pageToken);

		for (let i = 0; i < newIds.length; i += MAX_PAGE_SIZE) {
			const videos = await this.server.youtubeAPI.getVideos(newIds.slice(i, i + MAX_PAGE_SIZE));
			for (const video of videos) {
				// e.g. a video another channel uploaded to its playlist, or one older than its place suggested
				if (video.channelId !== channel.id || video.publishedAt < windowStart) {
					continue;
				}
				await this.storeVideo(video, now);
				run.newVideos++;
			}
		}

		await this.server.db.updateTable('youtube_channels').where('id', '=', channel.id).set({ lastScannedAt: now }).execute();
		run.channelsScanned++;
	}

	private async refreshVideos(now: Date, run: VideoGuidesRun) {
		const due = await this.server.db
			.selectFrom('youtube_videos')
			.where((eb) =>
				eb.or([
					eb('fetchedAt', '<', new Date(+now - REFRESH_AFTER)),
					eb.and([eb('publishedAt', '>', new Date(+now - RECENT_VIDEO_AGE)), eb('fetchedAt', '<', new Date(+now - RECENT_REFRESH_AFTER))]),
				])
			)
			.select('id')
			.execute();

		for (let i = 0; i < due.length; i += MAX_PAGE_SIZE) {
			const ids = due.slice(i, i + MAX_PAGE_SIZE).map((row) => row.id);
			const videos = await this.server.youtubeAPI.getVideos(ids);
			for (const video of videos) {
				await this.storeVideo(video, now);
				run.refreshedVideos++;
			}
			// Deleted or made private
			const gone = ids.filter((id) => !videos.some((video) => video.id === id));
			if (gone.length) {
				await this.server.db.deleteFrom('youtube_videos').where('id', 'in', gone).execute();
				run.removedVideos += gone.length;
			}
		}
	}

	/**
	 * Stores (or updates) a video and its army links.
	 *
	 * Links still in the description keep their row (and so their hidden matches), others are deleted.
	 *
	 * NOTE: they're analysed when matching, as that depends on the title and game data, both of which can change.
	 */
	private async storeVideo(video: YouTubeVideo, now: Date) {
		const shareCodes = extractShareCodes(video.description);

		await this.server.db.transaction().execute(async (tx) => {
			const details = {
				title: video.title.slice(0, 150),
				publishedAt: video.publishedAt,
				durationSec: Math.min(video.durationSec, MAX_DURATION_SEC),
				viewCount: Math.min(video.viewCount, MAX_VIEW_COUNT),
				fetchedAt: now,
			};
			await tx
				.insertInto('youtube_videos')
				.values({ id: video.id, channelId: video.channelId, ...details })
				.onDuplicateKeyUpdate(details)
				.execute();

			let remove = tx.deleteFrom('youtube_video_armies').where('videoId', '=', video.id);
			if (shareCodes.length) {
				remove = remove.where('shareCode', 'not in', shareCodes);
			}
			await remove.execute();

			for (const [position, shareCode] of shareCodes.entries()) {
				await tx.insertInto('youtube_video_armies').values({ videoId: video.id, position, shareCode }).onDuplicateKeyUpdate({ position }).execute();
			}
		});
	}

	private async pruneVideos(now: Date, run: VideoGuidesRun) {
		const result = await this.server.db
			.deleteFrom('youtube_videos')
			.where('publishedAt', '<', new Date(+now - WINDOW_DAYS * DAY))
			.executeTakeFirst();
		run.removedVideos += Number(result.numDeletedRows);
	}

	/**
	 * Matches every video army to every army (API and community) with the same signature, at any town hall it's likely for.
	 *
	 * Every video army is analysed again each time, so they're always up to date with the game data (and signature version).
	 */
	public async match(run?: VideoGuidesRun) {
		const rows = await this.server.db
			.selectFrom('youtube_video_armies as va')
			.innerJoin('youtube_videos as v', 'v.id', 'va.videoId')
			.select(['va.id', 'va.shareCode', 'v.title'])
			.execute();

		const videoArmies: { id: number; analysis: VideoArmyAnalysis[] }[] = [];
		for (const row of rows) {
			// Give other requests some breathing room
			await setImmediate();

			const analysis = analyseVideoArmy(row.shareCode, row.title, this.server.gameData);
			if (analysis.length) {
				videoArmies.push({ id: row.id, analysis });
			}
		}

		const signatures = Array.from(new Set(videoArmies.flatMap((va) => va.analysis.map((a) => a.signature))));
		const armies = await this.getArmiesBySignature(signatures);

		const matches: { videoArmyId: number; armyId: number; similarity: number }[] = [];
		for (const videoArmy of videoArmies) {
			for (const { townHall, army: resolved, signature } of videoArmy.analysis) {
				const thData = this.server.gameData.index.townHalls.byLevel(townHall)!;
				for (const army of armies.get(signature) ?? []) {
					matches.push({ videoArmyId: videoArmy.id, armyId: army.id, similarity: armySimilarity(resolved, army.shareCode, thData) });
				}
			}
		}

		await this.server.db.transaction().execute(async (tx) => {
			// Hidden ones are kept, so a later match doesn't show again
			await tx.deleteFrom('youtube_army_matches').where('hidden', '=', 0).execute();

			for (let i = 0; i < matches.length; i += INSERT_BATCH_SIZE) {
				await tx
					.insertInto('youtube_army_matches')
					.values(matches.slice(i, i + INSERT_BATCH_SIZE))
					.onDuplicateKeyUpdate({ similarity: sql`VALUES(similarity)` })
					.execute();
			}
		});

		if (run) {
			run.videoArmies = videoArmies.length;
			run.matches = matches.length;
		}
	}

	/** Armies (API and community) with any of the signatures, by signature */
	private async getArmiesBySignature(signatures: string[]) {
		const bySignature = new Map<string, { id: number; shareCode: ResolvedShareCode }[]>();

		if (!signatures.length) {
			return bySignature;
		}

		// No limit, as every army with the signatures is matched
		const { armies } = await this.server.army.getArmies(null, { signatures, source: 'any', limit: 0 });
		for (const army of armies) {
			const shareCode = new ArmyModel(this.server.gameData, army).toResolvedShareCode();
			bySignature.getOrInsert(army.signature!, []).push({ id: army.id, shareCode });
		}

		return bySignature;
	}

	/**
	 * Matches shown on armies' pages (as `m`).
	 *
	 * @param includeHidden should only be true for admins or internal usage.
	 */
	public shownMatchesSQL(includeHidden = false) {
		if (includeHidden) {
			return this.server.db.selectFrom('youtube_army_matches as m').where('m.similarity', '>=', MIN_SIMILARITY);
		}
		return this.server.db.selectFrom('youtube_army_matches as m').where('m.hidden', '=', 0).where('m.similarity', '>=', MIN_SIMILARITY);
	}

	/** How many videos each army's page lists, by army ID, leaving out those with none */
	public async countArmyGuides(armyIds: number[]): Promise<Map<number, number>> {
		if (!armyIds.length) {
			return new Map();
		}

		const rows = await this.shownMatchesSQL()
			.innerJoin('youtube_video_armies as va', 'va.id', 'm.videoArmyId')
			.innerJoin('youtube_videos as v', 'v.id', 'va.videoId')
			.where('m.armyId', 'in', armyIds)
			.select(['m.armyId', 'v.id as videoId', 'v.channelId', 'va.shareCode', 'm.hidden'])
			.orderBy('m.armyId')
			.orderBy('m.similarity', 'desc')
			.orderBy('v.publishedAt', 'desc')
			.execute();

		const counts = new Map<number, number>();

		const groupedByArmyID = Map.groupBy(rows, (row) => row.armyId);
		for (const [armyId, matches] of groupedByArmyID) {
			counts.set(armyId, listedGuides(matches).length);
		}

		return counts;
	}

	/** The videos shown on an army's page, most similar first, with how their army differs */
	public async getArmyGuides(army: Army, options: GetVideoGuidesOptions = {}): Promise<VideoGuide[]> {
		const { includeHidden = false } = options;

		const rows = await this.shownMatchesSQL(includeHidden)
			.innerJoin('youtube_video_armies as va', 'va.id', 'm.videoArmyId')
			.innerJoin('youtube_videos as v', 'v.id', 'va.videoId')
			.innerJoin('youtube_channels as c', 'c.id', 'v.channelId')
			.where('m.armyId', '=', army.id)
			.select([
				'v.id as videoId',
				'v.title',
				'v.publishedAt',
				'v.durationSec',
				'v.viewCount',
				'c.id as channelId',
				'c.title as channelTitle',
				'c.handle',
				'c.thumbnailUrl',
				'va.shareCode',
				'm.similarity',
				'm.hidden',
			])
			.orderBy('m.similarity', 'desc')
			.orderBy('v.publishedAt', 'desc')
			.execute();

		const shareCode = new ArmyModel(this.server.gameData, army).toResolvedShareCode();
		const thData = this.server.gameData.index.townHalls.byLevel(army.townHall)!;
		return listedGuides(rows).map((row) => {
			// At the army's town hall, which is the one it matched at (as signatures include it)
			const videoArmy = resolveShareCode(parseShareCode(row.shareCode), this.server.gameData, army.townHall).army;
			return {
				videoId: row.videoId,
				title: row.title,
				publishedAt: row.publishedAt,
				durationSec: row.durationSec,
				viewCount: row.viewCount,
				channel: {
					id: row.channelId,
					title: row.channelTitle,
					handle: row.handle,
					avatarUrl: row.thumbnailUrl ? `/api/videos/channels/${row.channelId}/avatar` : null,
				},
				shareCode: row.shareCode,
				similarity: row.similarity,
				differences: videoArmy ? armyDifferences(videoArmy, shareCode, thData) : { more: [], fewer: [], extras: [] },
				hidden: Boolean(row.hidden),
			};
		});
	}

	/** Admin overview */
	public async getOverview(req: RequestEvent): Promise<VideoGuidesOverview> {
		req.locals.requireRoles('admin');

		const [channels, unmatched] = await Promise.all([
			this.server.db
				.selectFrom('youtube_channels as c')
				.leftJoin('users as u', 'u.id', 'c.addedBy')
				.leftJoin(
					(eb) =>
						eb
							.selectFrom('youtube_videos as v')
							.leftJoin('youtube_video_armies as va', 'va.videoId', 'v.id')
							.groupBy('v.channelId')
							.select((eb) => [
								'v.channelId',
								eb.fn.count<number>('v.id').distinct().as('videos'),
								eb.fn.count<number>('va.videoId').distinct().as('withArmies'),
								eb.fn.count<number>('va.id').as('armies'),
								sql<number>`COUNT(DISTINCT IF(EXISTS (
									SELECT 1
									FROM youtube_army_matches m
									WHERE m.videoArmyId = va.id
										AND m.hidden = 0
										AND m.similarity >= ${MIN_SIMILARITY}
								), va.id, NULL))`.as('shown'),
							])
							.as('s'),
					(join) => join.onRef('s.channelId', '=', 'c.id')
				)
				.select(['c.id', 'c.handle', 'c.title', 'c.thumbnailUrl', 'c.lastScannedAt', 'u.username', 's.videos', 's.withArmies', 's.armies', 's.shown'])
				.orderBy('c.title')
				.execute(),
			this.getUnmatched(),
		]);

		const stats = this.server.youtubeAPI.stats;
		return {
			hasKey: this.server.youtubeAPI.hasKey,
			running: this._running,
			lastRun: this.lastRun ? { ...this.lastRun, at: +this.lastRun.at } : null,
			requests: {
				since: +stats.since,
				sent: stats.sent,
				quotaToday: stats.quotaToday,
				failures: Object.entries(stats.failures).map(([status, count]) => {
					return { status: Number(status), count };
				}),
				lastFailure: stats.lastFailure ? { at: +stats.lastFailure.at, message: stats.lastFailure.message } : null,
			},
			windowDays: WINDOW_DAYS,
			minSimilarity: MIN_SIMILARITY,
			channels: channels.map((row) => {
				return {
					id: row.id,
					handle: row.handle,
					title: row.title,
					thumbnailUrl: row.thumbnailUrl,
					lastScannedAt: row.lastScannedAt ? +row.lastScannedAt : null,
					addedBy: row.username,
					videos: Number(row.videos ?? 0),
					withArmies: Number(row.withArmies ?? 0),
					armies: Number(row.armies ?? 0),
					shown: Number(row.shown ?? 0),
				};
			}),
			unmatched: unmatched.map(({ title, ...row }) => {
				const analysis = analyseVideoArmy(row.shareCode, title, this.server.gameData);
				return {
					...row,
					title,
					townHalls: analysis.map((a) => a.townHall),
					name: analysis.length ? generatedName(analysis[0].army.units, analysis[0].townHall, this.server.gameData) : null,
				};
			}),
		};
	}

	/** The newest army links not shown on any army's page */
	private async getUnmatched() {
		const rows = await this.server.db
			.selectFrom('youtube_video_armies as va')
			.innerJoin('youtube_videos as v', 'v.id', 'va.videoId')
			.innerJoin('youtube_channels as c', 'c.id', 'v.channelId')
			.leftJoin('youtube_army_matches as m', (join) => join.onRef('m.videoArmyId', '=', 'va.id').on('m.hidden', '=', 0))
			.groupBy('va.id')
			.having((eb) => eb.or([eb(eb.fn.max('m.similarity'), 'is', null), eb(eb.fn.max('m.similarity'), '<', MIN_SIMILARITY)]))
			.select((eb) => [
				'v.id as videoId',
				'v.title',
				'c.title as channelTitle',
				'v.publishedAt',
				'va.shareCode',
				eb.fn.max('m.similarity').as('bestSimilarity'),
			])
			.orderBy('v.publishedAt', 'desc')
			.orderBy('va.position')
			.limit(MAX_UNMATCHED_SHOWN)
			.execute();

		return rows.map((row) => {
			return { ...row, publishedAt: +row.publishedAt, bestSimilarity: row.bestSimilarity ?? null };
		});
	}

	/**
	 * Adds a channel to scan (by URL, handle or ID), then runs straight away so its uploads are scanned.
	 *
	 * @returns the channel added
	 */
	public async addChannel(req: RequestEvent, data: unknown) {
		const user = req.locals.requireRoles('admin');

		if (!this.server.youtubeAPI.hasKey) {
			throw new Error('No API key is set');
		}

		const { channel: input } = channelInputSchema.parse(data);
		const ref = parseChannelInput(input);
		if (!ref) {
			throw new Error(`"${input}" isn't a valid YouTube channel URL, handle or ID`);
		}

		let channel: YouTubeChannel | null;
		if (ref.id) {
			channel = (await this.server.youtubeAPI.getChannels([ref.id]))[0];
		} else {
			channel = await this.server.youtubeAPI.getChannelByHandle(ref.handle!);
		}
		if (!channel) {
			throw new Error(`No YouTube channel found for "${input}"`);
		}

		const existing = await this.server.db.selectFrom('youtube_channels').where('id', '=', channel.id).select('id').executeTakeFirst();
		if (existing) {
			throw new Error(`"${channel.title}" is already added`);
		}

		await this.server.db
			.insertInto('youtube_channels')
			.values({ id: channel.id, ...channelDetails(channel), fetchedAt: new Date(), addedBy: user.id })
			.execute();
		this.log.info(`Added YouTube channel ${channel.title} (${channel.id})`);

		void this.run().catch((err) => {
			this.log.error('Failed to run after adding a channel:', err);
		});

		return { id: channel.id, title: channel.title };
	}

	/**
	 * A creator's avatar, downloaded once and cached in-memory, null if they have none or it couldn't be downloaded.
	 *
	 * Served by the site rather than linked to, as YouTube's image server throttles sites
	 * hot-linking its images directly, responding with status 429 and a HTML page.
	 */
	public async getChannelAvatar(channelId: string, now = Date.now()): Promise<ChannelAvatar | null> {
		const cached = this.avatars.get(channelId);
		if (cached && cached.expiresAt > now) {
			return cached.avatar;
		}

		// Only cached for channels that exist, so made up IDs can't fill the cache and waste resources
		const channel = await this.server.db.selectFrom('youtube_channels').where('id', '=', channelId).select('thumbnailUrl').executeTakeFirst();
		if (!channel?.thumbnailUrl) {
			this.avatars.delete(channelId);
			return null;
		}

		const entry = {
			avatar: this.downloadAvatar(channel.thumbnailUrl),
			expiresAt: now + AVATAR_TTL,
		};
		this.avatars.set(channelId, entry);

		const avatar = await entry.avatar;
		if (!avatar) {
			entry.expiresAt = now + AVATAR_FAILURE_TTL;
		}
		return avatar;
	}

	private async downloadAvatar(url: string): Promise<ChannelAvatar | null> {
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(AVATAR_TIMEOUT) });
			const contentType = response.headers.get('content-type') ?? '';
			if (!response.ok || !contentType.startsWith('image/')) {
				this.log.warn(`Failed to download a YouTube avatar (${response.status} ${contentType})`);
				return null;
			}
			const body = new Uint8Array(await response.arrayBuffer());
			if (body.byteLength > MAX_AVATAR_BYTES) {
				this.log.warn(`Not serving a YouTube avatar of ${body.byteLength} bytes`);
				return null;
			}
			return { body, contentType };
		} catch (err) {
			this.log.warn('Failed to download a YouTube avatar:', err);
			return null;
		}
	}

	/** Removes a channel, with its videos (so they're no longer shown) */
	public async removeChannel(req: RequestEvent, data: unknown) {
		req.locals.requireRoles('admin');

		const { id } = channelIdSchema.parse(data);
		await this.server.db.deleteFrom('youtube_channels').where('id', '=', id).execute();
		this.avatars.delete(id);
		this.log.info(`Removed YouTube channel ${id}`);
	}

	/** Hides (or shows again) a video on an army's page, e.g. a wrong match */
	public async setHidden(req: RequestEvent, data: unknown) {
		req.locals.requireRoles('admin');

		const { videoId, armyId, hidden } = hiddenSchema.parse(data);
		const videoArmyIds = this.server.db.selectFrom('youtube_video_armies').where('videoId', '=', videoId).select('id');
		await this.server.db
			.updateTable('youtube_army_matches')
			.where('armyId', '=', armyId)
			.where('videoArmyId', 'in', videoArmyIds)
			.set({ hidden: hidden ? 1 : 0 })
			.execute();
	}

	/** Runs now, rather than waiting for the next hourly run. */
	public async runNow(req: RequestEvent) {
		req.locals.requireRoles('admin');
		return this.run();
	}
}

/**
 * Of an army's matches (most similar first, then newest), those its page lists - one per video, and one
 * per creator and army link (e.g. a series linking the same army), so one creator can't fill the page.
 *
 * A hidden one (only ever included for admins) doesn't stand in for the creator's others.
 */
function listedGuides<T extends { videoId: string; channelId: string; shareCode: string; hidden: boolean | number }>(matches: T[]): T[] {
	const videos = new Set<string>();
	const links = new Set<string>();
	return matches.filter((match) => {
		const link = `${match.channelId}:${match.shareCode}`;
		if (videos.has(match.videoId) || links.has(link)) {
			return false;
		}
		videos.add(match.videoId);
		if (!match.hidden) {
			links.add(link);
		}
		return true;
	});
}

/** What's stored of a channel's details */
function channelDetails(channel: YouTubeChannel) {
	return {
		handle: channel.handle?.slice(0, 100) ?? null,
		title: channel.title.slice(0, 100),
		thumbnailUrl: channel.thumbnailUrl && channel.thumbnailUrl.length <= 255 ? channel.thumbnailUrl : null,
		uploadsPlaylistId: channel.uploadsPlaylistId,
	};
}

/** Parses a channel ID or handle, e.g. "https://www.youtube.com/@JudoSloth", "@JudoSloth" or "UC85aYbNSFjsJdxfpxgQr8tA" */
export function parseChannelInput(input: string): { id: string; handle?: undefined } | { id?: undefined; handle: string } | null {
	let value = input.trim();
	if (/^(https?:\/\/)?((www|m)\.)?youtube\.com\//i.test(value)) {
		const url = new URL(/^https?:/i.test(value) ? value : `https://${value}`);
		const [first, second] = url.pathname.split('/').filter(Boolean);
		if (first === 'channel' && second) {
			value = second;
		} else if (first?.startsWith('@')) {
			value = first;
		} else {
			return null;
		}
	}
	if (CHANNEL_ID_PATTERN.test(value)) {
		return { id: value };
	}
	const handle = value.match(HANDLE_PATTERN)?.[1];
	return handle ? { handle } : null;
}

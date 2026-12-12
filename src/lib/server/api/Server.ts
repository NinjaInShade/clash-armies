import type { RequestEvent } from '@sveltejs/kit';
import { CronJob } from 'cron';
import { AnnouncementAPI } from '#server/api/AnnouncementAPI.ts';
import { ArmyAPI } from '#server/api/ArmyAPI.ts';
import { ClashAdminAPI } from '#server/api/ClashAdminAPI.ts';
import { LiveMetaAdminAPI } from '#server/api/LiveMetaAdminAPI.ts';
import { LiveMetaAPI } from '#server/api/LiveMetaAPI.ts';
import { NotificationAPI } from '#server/api/NotificationAPI.ts';
import { OgImageAPI } from '#server/api/OgImageAPI.ts';
import { SitemapAPI } from '#server/api/SitemapAPI.ts';
import { UserAPI } from '#server/api/UserAPI.ts';
import { VideoGuidesAPI } from '#server/api/VideoGuidesAPI.ts';
import { deleteExpiredSessions } from '#server/auth/session.ts';
import { BattleCollector, type BattleCollectorSettings } from '#server/clash/BattleCollector.ts';
import { maintainBattlePartitions, rebuildFinishedBattlePartition, BATTLE_PARTITION_REBUILD_HOUR } from '#server/clash/battlePartitions.ts';
import { ClashAPI, type ClashAPISettings } from '#server/clash/ClashAPI.ts';
import { waitForDatabase, type Database } from '#server/db.ts';
import { GameData, type GameDataSettings } from '#server/game-data/GameData.ts';
import { logger, type Logger } from '#server/logger.ts';
import { migration } from '#server/migration/index.ts';
import { migrate } from '#server/migration/migrator.ts';
import { SettingsStore } from '#server/settingsStore.ts';
import { YouTubeAPI, type YouTubeAPISettings } from '#server/youtube/YouTubeAPI.ts';

/**
 * Settings to configure the server.
 */
type ServerSettings = {
	gameData?: GameDataSettings;
	clash?: ClashAPISettings;
	battleCollector?: BattleCollectorSettings;
	youtube?: YouTubeAPISettings;
};

type GetSafeRedirectOptions = {
	considerRedirectParam?: boolean;
	considerRefererHeader?: boolean;
	fallbackPath?: string;
};

/**
 * General place to keep business logic operations/tasks.
 * Currently doesn't handle any of the request cycle, but up for consideration (could help with testing).
 */
export class Server {
	public db: Database;
	public log: Logger;
	public settingsStore: SettingsStore;

	public army: ArmyAPI;
	public user: UserAPI;
	public notification: NotificationAPI;
	public sitemap: SitemapAPI;
	public announcement: AnnouncementAPI;
	public gameData: GameData;

	public clashAPI: ClashAPI;
	public clashAdmin: ClashAdminAPI;

	public battleCollector: BattleCollector;
	public liveMeta: LiveMetaAPI;
	public liveMetaAdmin: LiveMetaAdminAPI;

	public youtubeAPI: YouTubeAPI;
	public videoGuides: VideoGuidesAPI;

	public ogImage: OgImageAPI;

	/**
	 * The ID of the system user, set on startup.
	 *
	 * See `SYSTEM_USER` for more detail.
	 */
	public systemUserId!: number;

	private hourlyTaskJob: CronJob;

	private settings: ServerSettings;

	constructor(db: Database, settings: ServerSettings = {}) {
		this.db = db;
		this.settings = settings;
		this.log = logger('clash-armies:server');
		this.settingsStore = new SettingsStore(db);

		this.army = new ArmyAPI(this);
		this.user = new UserAPI(this);
		this.notification = new NotificationAPI(this);
		this.sitemap = new SitemapAPI(this);
		this.announcement = new AnnouncementAPI(this);

		this.gameData = new GameData(this, this.settings.gameData);

		this.clashAPI = new ClashAPI(this.settings.clash);
		this.clashAdmin = new ClashAdminAPI(this);

		this.battleCollector = new BattleCollector(this, this.settings.battleCollector);
		this.liveMeta = new LiveMetaAPI(this);
		this.liveMetaAdmin = new LiveMetaAdminAPI(this);

		this.youtubeAPI = new YouTubeAPI(this.settings.youtube);
		this.videoGuides = new VideoGuidesAPI(this);

		this.ogImage = new OgImageAPI(this);

		this.hourlyTaskJob = new CronJob('0 0 * * * *', async () => {
			return this.hourlyTask();
		});
	}

	public async init() {
		await waitForDatabase(this.db);
		await migrate(migration, this.db);

		this.systemUserId = await this.user.getSystemUserId();

		await this.maintainBattlePartitions();

		await this.gameData.sync();
		await this.gameData.loadData();

		// Before the hourly task first runs, so listing uses any changed settings
		await this.liveMetaAdmin.init();

		this.hourlyTaskJob.start();
		this.hourlyTaskJob.fireOnTick();

		await this.army.init();
		await this.user.init();
		await this.notification.init();
		await this.announcement.init();

		// Before the sitemap, which includes its pages
		await this.liveMeta.init();

		await this.sitemap.init();

		// Before collection starts, so it runs with any changed settings
		await this.clashAdmin.init();

		this.battleCollector.start();
	}

	public async dispose(reason?: string) {
		const start = Date.now();
		this.log.info('Disposing server');

		await this.notification.dispose();
		await this.user.dispose();
		await this.army.dispose();

		await Promise.all([this.battleCollector.dispose(), this.clashAPI.dispose(), this.youtubeAPI.dispose()]);

		this.hourlyTaskJob.stop();
		await this.db.destroy();

		const duration = Date.now() - start;
		this.log.info(`Server disposed in ${duration}ms ${reason ? `[${reason}]` : ''}`);
	}

	public getSafeRedirect(req: RequestEvent, options: GetSafeRedirectOptions = {}) {
		const { considerRedirectParam = false, considerRefererHeader = false, fallbackPath = '/' } = options;

		const redirectQuery = req.url.searchParams.get('r');
		const refererHeader = req.request.headers.get('referer');

		// We use this just to build a convenient URL object.
		// But we never actually use the base url, only pathname & params.
		const URL_BASE = 'http://localhost';

		let redirectTo: URL;
		if (considerRedirectParam && redirectQuery) {
			const decoded = decodeURIComponent(redirectQuery);
			redirectTo = new URL(decoded, URL_BASE);
		} else if (considerRefererHeader && refererHeader) {
			const decoded = decodeURIComponent(refererHeader);
			redirectTo = new URL(decoded, URL_BASE);
		} else {
			redirectTo = new URL(fallbackPath, URL_BASE);
		}

		// Ensure redirect can't be to a different site, to prevent open redirect attacks
		return `${redirectTo.pathname}${redirectTo.search}`;
	}

	private async hourlyTask() {
		const start = Date.now();
		this.log.info('Running hourly task...');

		try {
			await this.purgeExpiredSessions();
		} catch (err) {
			this.log.error('Failed to purge old sessions:', err);
		}
		try {
			await this.notification.purgeOldNotifications();
		} catch (err) {
			this.log.error('Failed to purge old notifications:', err);
		}
		try {
			await this.army.metrics.purgeOldEvents();
		} catch (err) {
			this.log.error('Failed to purge old metric events:', err);
		}

		await this.maintainBattlePartitions();
		if (new Date().getUTCHours() === BATTLE_PARTITION_REBUILD_HOUR) {
			try {
				await rebuildFinishedBattlePartition(this.db);
			} catch (err) {
				// Not fatal, the month just stays bigger on disk (it's retried the next day)
				this.log.error('Failed to rebuild API battle partition:', err);
			}
		}
		// TODO: prune months older than N years (e.g. 5)?

		if (this.clashAPI.hasToken) {
			try {
				await this.liveMeta.runListing();
			} catch (err) {
				// Not fatal, the listings just stay as they were until the next run
				this.log.error('Failed to run the live meta listing:', err);
			}
		}

		// After listing, as it can create and refresh API armies to match
		try {
			await this.videoGuides.run();
		} catch (err) {
			// Not fatal, the videos and matches just stay as they were until the next run
			this.log.error('Failed to run YouTube guides:', err);
		}

		const duration = Date.now() - start;
		this.log.info(`Finished hourly task in ${duration}ms`);
	}

	private async purgeExpiredSessions() {
		const start = Date.now();
		this.log.info('Deleting expired sessions...');

		await deleteExpiredSessions();

		const duration = Date.now() - start;
		this.log.info(`Deleted expired sessions in ${duration}ms`);
	}

	private async maintainBattlePartitions() {
		try {
			await maintainBattlePartitions(this.db);
		} catch (err) {
			// Failing here isn't fatal - new battles fall into `pmax`,
			// which still *works* but does lose partition pruning.
			// TODO: flag this up in the admin UI somewhere?
			this.log.error('Failed to maintain API battle partitions:', err);
		}
	}
}

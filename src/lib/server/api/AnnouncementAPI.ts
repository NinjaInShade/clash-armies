import type { RequestEvent } from '@sveltejs/kit';
import z from 'zod';
import type { Server } from '#server/api/Server.ts';
import { logger, type Logger } from '#server/logger.ts';
import { ANNOUNCEMENT_DISMISSED_COOKIE, ANNOUNCEMENT_MAX_LENGTH, ANNOUNCEMENT_THEMES, type Announcement } from '#shared/announcement.ts';

const announcementSchema = z.object({
	message: z.string().trim().max(ANNOUNCEMENT_MAX_LENGTH, `Message must be at most ${ANNOUNCEMENT_MAX_LENGTH} characters`),
	theme: z.enum(ANNOUNCEMENT_THEMES),
});

export class AnnouncementAPI {
	public log: Logger;

	private server: Server;

	/** Current announcement, cached */
	private _current: Announcement | null = null;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:announcement');
	}

	public async init() {
		const saved = await this.server.settingsStore.get('announcement');
		const result = announcementSchema.safeParse(saved?.value);
		if (saved && saved.value !== null && !result.success) {
			this.log.warn('Ignoring saved announcement, as it is no longer valid');
		}
		if (saved && result.success && result.data.message) {
			this._current = toAnnouncement(result.data, saved.updatedTime, saved.updatedBy);
		} else {
			this._current = null;
		}
	}

	/** The announcement being shown (null if none) */
	public get current() {
		return this._current;
	}

	/** The announcement to show this visitor (null if none or they dismissed it) */
	public getForVisitor(req: RequestEvent) {
		const current = this._current;
		if (!current) {
			return null;
		}
		const dismissed = req.cookies.get(ANNOUNCEMENT_DISMISSED_COOKIE);
		return dismissed === String(current.updatedAt) ? null : current;
	}

	/** Shows an announcement to every visitor straight away (an empty message removes it) */
	public async update(req: RequestEvent, data: unknown) {
		const user = req.locals.requireRoles('admin');

		const parsed = announcementSchema.parse(data);
		const value = parsed.message ? parsed : null;
		await this.server.settingsStore.set('announcement', value, user.id);

		// Re-read for the saved time, which identifies it
		await this.init();

		return this._current;
	}
}

function toAnnouncement(data: z.infer<typeof announcementSchema>, updatedTime: Date, updatedBy: string | null): Announcement {
	return { ...data, updatedAt: updatedTime.getTime(), updatedBy };
}

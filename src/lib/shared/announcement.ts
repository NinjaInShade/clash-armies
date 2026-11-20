export const ANNOUNCEMENT_THEMES = ['info'] as const;

export type AnnouncementTheme = (typeof ANNOUNCEMENT_THEMES)[number];

/**
 * A message shown to every visitor, set from the admin panel.
 */
export type Announcement = {
	message: string;
	theme: AnnouncementTheme;
	/** When it was last saved */
	updatedAt: number;
	/** Who last saved it (null if their account is gone) */
	updatedBy: string | null;
};

export const ANNOUNCEMENT_MAX_LENGTH = 500;

/** Cookie holding the `updatedAt` of the announcement a visitor dismissed */
export const ANNOUNCEMENT_DISMISSED_COOKIE = 'announcement_dismissed';

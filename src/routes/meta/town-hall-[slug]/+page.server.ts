import { error } from '@sveltejs/kit';
import { townHallListingPageMeta, type LinkPreviewMeta } from '#shared/pageMeta.ts';
import { ARMIES_PAGE_SIZE, MIN_RANKED_TOWN_HALL } from '#shared/utils.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (req) => {
	const townHall = Number(req.params.slug);
	const server = req.locals.server;
	// Below the lowest ranked town hall, there are never any listings
	if (!Number.isInteger(townHall) || townHall < MIN_RANKED_TOWN_HALL || !server.gameData.index.townHalls.byLevel(townHall)) {
		return error(404);
	}
	const query = server.army.parseArmyListQuery(req.url.searchParams);

	// The page meta (link preview) is about the whole listing, not e.g. a search or later page of it (which only params give)
	// NOTE: link previews only read SSR pages, so client-side navigation should skip it
	const needsPreviewListing = !req.isDataRequest && req.url.searchParams.size > 0;
	const [{ armies, total }, previewListing] = await Promise.all([
		server.liveMeta.getListing(req, { ...query, townHall, limit: ARMIES_PAGE_SIZE }),
		needsPreviewListing ? server.liveMeta.getListing(req, { townHall, limit: 1 }) : null,
	]);
	let pageMeta: LinkPreviewMeta | null = null;
	if (!req.isDataRequest) {
		const listing = previewListing ?? { armies, total };
		pageMeta = townHallListingPageMeta(townHall, listing.armies[0] ?? null, listing.total);
	}

	return { armies, total, pageMeta, ogImage: server.ogImage.townHallImagePath(townHall) };
};

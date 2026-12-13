import { error } from '@sveltejs/kit';
import z from 'zod';
import { unitPageFilters } from '#server/unitPages.ts';
import { unitListingPageMeta, type LinkPreviewMeta } from '#shared/pageMeta.ts';
import { ARMIES_PAGE_SIZE, UNIT_PAGE_TYPES } from '#shared/utils.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (req) => {
	const { type } = req.params;
	const slug = z.string().trim().min(1).parse(req.params.slug);
	const server = req.locals.server;
	const query = server.army.parseArmyListQuery(req.url.searchParams);
	const unit = unitPageFilters(server.gameData.index, type, slug, query);
	if (!unit) {
		return error(404);
	}

	// The page meta (link preview) is about the whole listing, not e.g. a search or later page of it (which only params give)
	// NOTE: link previews only read SSR pages, so client-side navigation should skip it
	const needsPreviewListing = !req.isDataRequest && req.url.searchParams.size > 0;
	// NOTE: this should never come back `null` as `unit` itself was already checked above
	const unitOnly = needsPreviewListing ? unitPageFilters(server.gameData.index, type, slug, {}) : null;

	const [{ armies, total }, previewListing] = await Promise.all([
		server.liveMeta.getListing(req, { ...query, ...unit.filters, limit: ARMIES_PAGE_SIZE }),
		needsPreviewListing ? server.liveMeta.getListing(req, { ...unitOnly?.filters, limit: 1 }) : null,
	]);
	let pageMeta: LinkPreviewMeta | null = null;
	if (!req.isDataRequest) {
		const listing = previewListing ?? { armies, total };
		pageMeta = unitListingPageMeta(unit.name, listing.armies[0] ?? null, listing.total);
	}

	return { armies, total, name: unit.name, type: UNIT_PAGE_TYPES[type], pageMeta };
};

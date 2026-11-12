import { error } from '@sveltejs/kit';
import z from 'zod';
import { unitPageFilters } from '#server/unitPages.ts';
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
	const { armies, total } = await server.army.getArmies(req, { ...query, ...unit.filters, sort: 'score', limit: ARMIES_PAGE_SIZE });
	return { armies, total, name: unit.name, type: UNIT_PAGE_TYPES[type] };
};

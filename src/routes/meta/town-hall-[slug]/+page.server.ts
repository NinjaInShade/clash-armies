import { error } from '@sveltejs/kit';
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
	const { armies, total } = await server.liveMeta.getListing(req, { ...query, townHall, limit: ARMIES_PAGE_SIZE });
	return { armies, total, ogImage: server.ogImage.townHallImagePath(townHall) };
};

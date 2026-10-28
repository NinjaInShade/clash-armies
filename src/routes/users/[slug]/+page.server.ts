import { error } from '@sveltejs/kit';
import z from 'zod';
import { isSystemUsername } from '#server/api/UserAPI.ts';
import { ARMIES_PAGE_SIZE } from '#shared/utils.ts';
import { parsePageParam } from '#shared/validation.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (req) => {
	req.depends('ca:savedArmies');
	const username = z.string().parse(req.params.slug);
	if (isSystemUsername(username)) {
		// System users (e.g. the owner of every live meta army) have no profile of their own
		return error(404, `Could not find user "${username}"`);
	}
	const page = parsePageParam(req.url.searchParams.get('page'));
	const savedPage = parsePageParam(req.url.searchParams.get('savedPage'));

	const server = req.locals.server;
	const { armies, total } = await server.army.getArmies(req, { username, limit: ARMIES_PAGE_SIZE, page });
	const { armies: savedArmies, total: savedTotal } = await server.army.getSavedArmies(req, {
		username,
		limit: ARMIES_PAGE_SIZE,
		page: savedPage,
	});

	const user = await server.user.getUser(req, username);
	if (!user) {
		return error(404, `Could not find user "${username}"`);
	}

	return { armies, total, savedArmies, savedTotal, user };
};

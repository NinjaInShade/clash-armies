import { error } from '@sveltejs/kit';
import z from 'zod';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (req) => {
	const id = z.number().parse(+req.params.slug);

	const server = req.locals.server;
	const army = await server.army.getArmy(req, id, { includeGuideContent: true });
	if (!army) {
		return error(404);
	}
	if (army.source === 'api') {
		return error(403, "Live Meta armies can't be edited");
	}

	return { army };
};

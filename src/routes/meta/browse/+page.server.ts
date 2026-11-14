import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (req) => {
	return { used: req.locals.server.liveMeta.summary.used };
};

import { endpoint } from '#server/utils.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = endpoint(async (req) => {
	const server = req.locals.server;

	const overview = await server.liveMetaAdmin.getOverview(req);

	return Response.json(overview, { status: 200 });
});

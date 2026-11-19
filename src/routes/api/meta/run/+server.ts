import { endpoint } from '#server/utils.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = endpoint(async (req) => {
	const server = req.locals.server;

	const run = await server.liveMetaAdmin.runListing(req);

	return Response.json(run, { status: 200 });
});

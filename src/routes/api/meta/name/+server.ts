import { endpoint } from '#server/utils.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = endpoint(async (req) => {
	const server = req.locals.server;
	const data = await req.request.json();

	await server.liveMetaAdmin.setCustomName(req, data);

	return Response.json({}, { status: 200 });
});

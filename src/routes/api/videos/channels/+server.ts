import { endpoint } from '#server/utils.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = endpoint(async (req) => {
	const server = req.locals.server;
	const data = await req.request.json();

	const channel = await server.videoGuides.addChannel(req, data);

	return Response.json(channel, { status: 200 });
});

export const DELETE: RequestHandler = endpoint(async (req) => {
	const server = req.locals.server;
	const data = await req.request.json();

	await server.videoGuides.removeChannel(req, data);

	return Response.json({}, { status: 200 });
});

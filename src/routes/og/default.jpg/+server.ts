import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (req) => {
	const { ogImage } = req.locals.server;
	const version = req.url.searchParams.get('v');
	// No fallback, as *it is* the fallback
	return ogImage.respond(req, () => ogImage.getDefaultImage(version), { fallback: false });
};

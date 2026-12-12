import z from 'zod';
import { ogImageNotFoundResponse } from '#server/api/OgImageAPI.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (req) => {
	const schema = z.object({
		townHall: z
			.string()
			.regex(/^[1-9]\d{0,2}$/)
			.transform(Number),
	});
	const parsed = schema.safeParse({ townHall: req.params.slug });
	if (!parsed.success) {
		return ogImageNotFoundResponse();
	}

	const { ogImage } = req.locals.server;
	const version = req.url.searchParams.get('v');
	const townHall = parsed.data.townHall;
	return ogImage.respond(req, () => ogImage.getTownHallImage(req, townHall, version));
};

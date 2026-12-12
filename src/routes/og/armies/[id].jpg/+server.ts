import z from 'zod';
import { ogImageNotFoundResponse } from '#server/api/OgImageAPI.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (req) => {
	const schema = z.object({
		id: z
			.string()
			.regex(/^[1-9]\d{0,8}$/)
			.transform(Number),
	});
	const parsed = schema.safeParse({ id: req.params.id });
	if (!parsed.success) {
		return ogImageNotFoundResponse();
	}

	const { ogImage } = req.locals.server;
	const version = req.url.searchParams.get('v');
	const id = parsed.data.id;
	return ogImage.respond(req, () => ogImage.getArmyImage(req, id, version));
};

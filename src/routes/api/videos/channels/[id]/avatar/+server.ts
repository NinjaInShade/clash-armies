import { error } from '@sveltejs/kit';
import { AVATAR_TTL } from '#server/api/VideoGuidesAPI.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (req) => {
	const server = req.locals.server;

	const avatar = await server.videoGuides.getChannelAvatar(req.params.id);
	if (!avatar) {
		return error(404);
	}

	return new Response(avatar.body, {
		headers: {
			'Content-Type': avatar.contentType,
			'Cache-Control': `public, max-age=${AVATAR_TTL / 1000}`,
		},
	});
};

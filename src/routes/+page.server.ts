import type { PageServerLoad } from './$types';

const SHOW_NEWEST_ARMIES = 5;

export const load: PageServerLoad = async (req) => {
	const server = req.locals.server;

	const [leaders, newest] = await Promise.all([
		server.liveMeta.getTownHallLeaders(req),
		server.army.getArmies(req, { sort: 'new', limit: SHOW_NEWEST_ARMIES }),
	]);
	const { battlesThisWeek, trackedPlayers, listedArmies } = server.liveMeta.summary;

	return {
		leaders,
		newestArmies: newest.armies,
		stats: { battlesThisWeek, trackedPlayers, listedArmies, communityArmies: newest.total },
	};
};

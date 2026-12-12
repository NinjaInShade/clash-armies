import { error } from '@sveltejs/kit';
import z from 'zod';
import { ArmyModel } from '#models/Army.svelte.ts';
import { armyOptions } from '#server/clash/armyChoices.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (req) => {
	const id = z.number().parse(+req.params.slug);

	const server = req.locals.server;
	const army = await server.army.getArmy(req, id, { includeGuideContent: true, includeFullComments: true });
	if (!army) {
		return error(404);
	}

	const liveMeta = army.source === 'api' ? await server.liveMeta.getArmyStats(army.id) : null;
	const liveMetaArmyOptions = liveMeta ? armyOptions(new ArmyModel(server.gameData, army).toResolvedShareCode(), army.townHall, server.gameData) : null;

	const videoGuides = await server.videoGuides.getArmyGuides(army, { includeHidden: req.locals.hasRoles('admin') });

	return { army, liveMeta, liveMetaArmyOptions, videoGuides, ogImage: server.ogImage.armyImagePath(army) };
};

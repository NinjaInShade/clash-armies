import type { Component } from 'svelte';
import type { ArmyModel } from '#models/Army.svelte.ts';
import { formatCount } from './format.ts';

export type ArmyTag = { label: string; icon?: Component; colour?: 'orange' | 'purple' };

export function getTags(army: ArmyModel): ArmyTag[] {
	const tags: ArmyTag[] = [];
	if (army.source === 'api') {
		tags.push({ label: `TH${army.townHall}`, colour: 'orange' });
		if (!army.listingStats) {
			// Not from a listing (e.g. saved armies on a user's page, or a retired army)
			tags.push({ label: 'Live meta', colour: 'orange' });
			return tags;
		}
		const { rank, battles, threeStarRate, townHallThreeStarRate, avgDestruction, mostUsed } = army.listingStats;
		tags.push({ label: `#${rank}`, colour: 'orange' });
		if (mostUsed) {
			tags.push({ label: 'Most used', colour: 'orange' });
		}
		tags.push({ label: `3★ ${Math.round(threeStarRate * 100)}% (avg ${Math.round(townHallThreeStarRate * 100)}%)`, colour: 'orange' });
		tags.push({ label: `${Math.round(avgDestruction)}% destruction`, colour: 'orange' });
		tags.push({ label: formatCount(battles, 'battle'), colour: 'orange' });
	} else {
		tags.push({ label: `TH${army.townHall}` });
		tags.push(...getCommunityTags(army));
	}
	return tags;
}

export function getCommunityTags(army: ArmyModel): ArmyTag[] {
	const armyStats = army.getStats();
	const tags: ArmyTag[] = [];
	tags.push({ label: armyStats.type });
	if (armyStats.hasGuide) {
		tags.push({ label: 'Guide' });
	}
	for (const tag of army.tags) {
		tags.push({ label: tag });
	}
	return tags;
}

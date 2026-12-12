import type { UnitModel } from '#models/Unit.svelte.ts';
import { sortCampUnits } from '#shared/gameData.ts';
import { hasImage } from './assets.ts';

/** In the order an army's camp shows them, without any missing an image */
export function campUnits(units: UnitModel[]) {
	return sortCampUnits(units, (unit) => unit.info).filter((unit) => {
		return hasImage('units', unit.info.name);
	});
}

/** Up to `capacity` of `items`, or when they don't all fit, one fewer, so the last slot can say how many `more` there are */
export function capped<T>(items: T[], capacity: number): { shown: T[]; more: number } {
	if (items.length <= capacity) {
		return { shown: items, more: 0 };
	}
	const shown = items.slice(0, Math.max(0, capacity - 1));
	return { shown, more: items.length - shown.length };
}

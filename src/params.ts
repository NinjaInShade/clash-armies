import { defineParams } from '@sveltejs/kit/params';
import { UNIT_PAGE_TYPES, type UnitPageSegment } from '#shared/utils.ts';

export const params = defineParams({
	/** A unit page's URL segment, e.g. `troops` (see {@link UNIT_PAGE_TYPES}) */
	unitPage: (param) => {
		// Not `in`, which would also match inherited keys (e.g. `constructor`)
		if (Object.hasOwn(UNIT_PAGE_TYPES, param)) {
			return param as UnitPageSegment;
		}
		return undefined;
	},
});

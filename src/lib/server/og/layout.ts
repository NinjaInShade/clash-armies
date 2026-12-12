/** Lines of cards */
export type CardLines = {
	/** How many cards fit (counting the last "+n" card when they don't all fit) */
	capacity: number;
	lines: number;
	/** Across the cards, so they're as evenly across their lines as they fit (e.g. 4+4 rather than 7+1) */
	maxWidth: number;
};

export type ArmyPanelLayout = {
	/** Of every card (units, heroes, clan castle) */
	size: number;
	/** Whether everything fits, otherwise some of the cards are summed up in a last "+n" card (only ever at the smallest size) */
	fits: boolean;
	innerWidth: number;
	innerHeight: number;
	units: CardLines;
	heroes: CardLines;
	/** Of the clan castle's units (`capacity` doesn't count its clan castle card, but `maxWidth` does) */
	cc: CardLines;
};

export type ArmyPanelCounts = { units: number; heroes: number; cc: number; pets: boolean };

/** A wrapping line of cards */
type Block = { count: number; itemWidth: number; gap: number };

/** Of an army panel */
export const PANEL_PADDING = 18;
/** Between cards, and their lines */
export const CARD_GAP = 8;
/** Between the units, heroes and clan castle */
export const ROW_GAP = 14;
/** Between hero groups (each with their equipment and pet) */
export const HERO_GAP = 16;
/** Biggest card size - big enough that few cards fill the panel, but not so big that they look blown up */
export const MAX_CARD_SIZE = 120;
export const MIN_CARD_SIZE = 46;

/**
 * Card sizes to try (for every card, i.e. units, heroes, clan castle), biggest first.
 *
 * NOTE: every size between, since a slightly bigger one can wrap cards onto another line and fill the panel better (e.g. 13 units on 2 lines rather than 1)
 */
const SIZES = Array.from({ length: MAX_CARD_SIZE - MIN_CARD_SIZE + 1 }, (_, idx) => MAX_CARD_SIZE - idx);

/** How much a hero group takes up across, at a size (`pets` when its town hall can have pets) */
export function heroGroupWidth(size: number, pets: boolean) {
	return size + 4 + heroIconSize(size) + (pets ? 4 + heroIconSize(size) : 0);
}

/** Of equipment and pets (two stacked fill a hero's height) */
export function heroIconSize(size: number) {
	// Rounded down, so two of them (and the gap) don't overflow an odd size
	return Math.floor((size - 4) / 2);
}

/**
 * An army panel's cards. The biggest that fit, with units, heroes and clan castle each on their own line(s).
 *
 * What doesn't fit (only ever at the smallest size) is summed up in a final "+n" card.
 *
 * Heroes and clan castle get a line each, and units the rest.
 */
export function armyPanelLayout(panel: { width: number; height: number }, counts: ArmyPanelCounts): ArmyPanelLayout {
	const innerWidth = panel.width - PANEL_PADDING * 2;
	const innerHeight = panel.height - PANEL_PADDING * 2;

	const perLine = (block: Block) => Math.max(1, Math.floor((innerWidth + block.gap) / (block.itemWidth + block.gap)));
	const lineCount = (block: Block) => Math.max(1, Math.ceil(block.count / perLine(block)));
	const linesHeight = (size: number, lines: number) => lines * size + (lines - 1) * CARD_GAP;

	// i.e. the hero and clan castle lines
	const extrasHeight = (size: number, heroLines: number, ccLines: number) => {
		const heroes = counts.heroes ? ROW_GAP + linesHeight(size, heroLines) : 0;
		const cc = counts.cc ? ROW_GAP + linesHeight(size, ccLines) : 0;
		return heroes + cc;
	};

	const blocks = (size: number) => {
		return {
			units: { count: counts.units, itemWidth: size, gap: CARD_GAP },
			heroes: { count: counts.heroes, itemWidth: heroGroupWidth(size, counts.pets), gap: HERO_GAP },
			// Plus its clan castle card
			cc: { count: counts.cc + 1, itemWidth: size, gap: CARD_GAP },
		} satisfies Record<string, Block>;
	};
	const blocksHeight = (size: number) => {
		const { units, heroes, cc } = blocks(size);
		return linesHeight(size, lineCount(units)) + extrasHeight(size, lineCount(heroes), lineCount(cc));
	};

	const cardLines = (block: Block, lines: number, capacity: number, slots: number): CardLines => {
		const maxWidth = Math.ceil(slots / lines) * (block.itemWidth + block.gap) - block.gap;
		return { capacity, lines, maxWidth };
	};

	const fitting = SIZES.find((size) => blocksHeight(size) <= innerHeight);
	const fits = fitting !== undefined;
	const size = fitting ?? MIN_CARD_SIZE;
	const { units, heroes, cc } = blocks(size);

	const heroLines = fits ? lineCount(heroes) : 1;
	const ccLines = fits ? lineCount(cc) : 1;
	// As many lines as fit (up to one per unit), so units fill the panel down rather than leave a gap at its bottom (e.g. 7+6 rather than 13 on one line)
	const fittingUnitLines = Math.max(1, Math.floor((innerHeight - extrasHeight(size, heroLines, ccLines) + CARD_GAP) / (size + CARD_GAP)));
	const unitLines = fits ? Math.min(fittingUnitLines, Math.max(1, counts.units)) : fittingUnitLines;

	const unitsCapacity = perLine(units) * unitLines;
	const heroesCapacity = perLine(heroes) * heroLines;
	const ccCapacity = perLine(cc) * ccLines - 1;

	return {
		size,
		fits,
		innerWidth,
		innerHeight,
		units: cardLines(units, unitLines, unitsCapacity, Math.min(counts.units, unitsCapacity)),
		heroes: cardLines(heroes, heroLines, heroesCapacity, Math.min(counts.heroes, heroesCapacity)),
		cc: cardLines(cc, ccLines, ccCapacity, Math.min(counts.cc, ccCapacity) + 1),
	};
}

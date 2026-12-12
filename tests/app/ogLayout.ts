import { describe, it } from 'vitest';
import {
	armyPanelLayout,
	CARD_GAP,
	HERO_GAP,
	heroGroupWidth,
	MAX_CARD_SIZE,
	MIN_CARD_SIZE,
	ROW_GAP,
	type ArmyPanelCounts,
	type ArmyPanelLayout,
	type CardLines,
} from '#server/og/layout.ts';
import { capped } from '#server/og/utils.ts';
import { assert, SeededRandom } from '../testutil';

/** Like `ArmyImage`'s panels, with and without its battle stats beside them */
const PANELS = [
	{ width: 1104, height: 368 },
	{ width: 784, height: 368 },
];

/** Beyond what armies can have, to also cover what they can't (yet...) */
const MAX_UNITS = 30;
const MAX_HEROES = 6;
const MAX_CC = 12;

/**
 * Asserts what every army panel layout should be (e.g. that its cards fit the panel).
 */
function assertLayout(layout: ArmyPanelLayout, counts: ArmyPanelCounts) {
	const context = JSON.stringify(counts);
	assert.isAtLeast(layout.size, MIN_CARD_SIZE, context);
	assert.isAtMost(layout.size, MAX_CARD_SIZE, context);
	if (!layout.fits) {
		assert.strictEqual(layout.size, MIN_CARD_SIZE, `Should only leave cards out at the smallest size: ${context}`);
	}

	// Every card is shown, or summed up in the last "+n" card (and only when they don't all fit)
	const lines = [
		{ name: 'units', lines: layout.units, count: counts.units, itemWidth: layout.size, gap: CARD_GAP, extraCards: 0 },
		{ name: 'heroes', lines: layout.heroes, count: counts.heroes, itemWidth: heroGroupWidth(layout.size, counts.pets), gap: HERO_GAP, extraCards: 0 },
		{ name: 'cc', lines: layout.cc, count: counts.cc, itemWidth: layout.size, gap: CARD_GAP, extraCards: 1 },
	];
	for (const { name, lines: cardLines, count, itemWidth, gap, extraCards } of lines) {
		if (!count) {
			continue;
		}
		const { shown, more } = capped(Array.from({ length: count }), cardLines.capacity);
		assert.strictEqual(shown.length + more, count, `${name} should all be shown or summed up: ${context}`);
		if (layout.fits) {
			assert.strictEqual(more, 0, `${name} should all be shown when they fit: ${context}`);
		}
		const cards = shown.length + (more ? 1 : 0) + extraCards;
		assertCardsFit(cardLines, cards, itemWidth, gap, layout.innerWidth, `${name}: ${context}`);
	}

	// Every line fits the panel's height
	const height = panelHeight(layout, counts);
	assert.isAtMost(height, layout.innerHeight, `Should fit the panel's height: ${context}`);

	// Units fill the panel down (when everything fits), unless there's a line per unit already
	if (layout.fits && layout.units.lines < Math.max(1, counts.units)) {
		assert.isAbove(height + layout.size + CARD_GAP, layout.innerHeight, `Units should take another line when it fits: ${context}`);
	}
}

/** That `cards` fit across their lines (at `maxWidth`, which they wrap at) */
function assertCardsFit(cardLines: CardLines, cards: number, itemWidth: number, gap: number, innerWidth: number, context: string) {
	const perLine = Math.floor((cardLines.maxWidth + gap) / (itemWidth + gap));
	assert.isAtMost(cardLines.maxWidth, innerWidth, `Should fit the panel's width: ${context}`);
	assert.isAtLeast(perLine * cardLines.lines, cards, `Cards should fit their lines: ${context}`);
}

function panelHeight(layout: ArmyPanelLayout, counts: ArmyPanelCounts) {
	const linesHeight = (lines: number) => {
		return lines * layout.size + (lines - 1) * CARD_GAP;
	};
	let height = linesHeight(layout.units.lines);
	if (counts.heroes) {
		height += ROW_GAP + linesHeight(layout.heroes.lines);
	}
	if (counts.cc) {
		height += ROW_GAP + linesHeight(layout.cc.lines);
	}
	return height;
}

/** Every combination of counts (up to the maximums above) */
function everyCount(): ArmyPanelCounts[] {
	const counts: ArmyPanelCounts[] = [];
	for (let units = 0; units <= MAX_UNITS; units++) {
		for (let heroes = 0; heroes <= MAX_HEROES; heroes++) {
			for (let cc = 0; cc <= MAX_CC; cc++) {
				counts.push({ units, heroes, cc, pets: false }, { units, heroes, cc, pets: true });
			}
		}
	}
	return counts;
}

describe('OG image layout', function () {
	describe('Capped cards', function () {
		it('Should show every card that fits', function () {
			assert.deepEqual(capped([1, 2, 3], 3), { shown: [1, 2, 3], more: 0 });
			assert.deepEqual(capped([], 0), { shown: [], more: 0 });
		});

		it('Should sum up the rest in the last card when they do not all fit', function () {
			assert.deepEqual(capped([1, 2, 3, 4], 3), { shown: [1, 2], more: 2 });
			assert.deepEqual(capped([1, 2, 3], 1), { shown: [], more: 3 });
			assert.deepEqual(capped([1, 2, 3], 0), { shown: [], more: 3 });
		});
	});

	describe('Hero group', function () {
		it('Should take up a hero, its equipment (stacked), then its pet', function () {
			// The hero, a gap, then a column of equipment (half its size, less the gap between them)
			assert.equal(heroGroupWidth(72, false), 72 + 4 + 34);
			// Then another gap and the pet's column
			assert.equal(heroGroupWidth(72, true), 72 + 4 + 34 + 4 + 34);
			// Rounded down, so two icons (and their gap) never overflow an odd size
			assert.equal(heroGroupWidth(73, true), 73 + 4 + 34 + 4 + 34);
		});
	});

	describe('Army panel', function () {
		it('Should fit every combination of cards in its panels', function () {
			for (const panel of PANELS) {
				for (const counts of everyCount()) {
					assertLayout(armyPanelLayout(panel, counts), counts);
				}
			}
		});

		it('Should fit random cards in random panels', function () {
			const random = new SeededRandom(1);
			for (let idx = 0; idx < 20_000; idx++) {
				// Tall enough for a line each of units, heroes and clan castle at the smallest size
				const panel = { width: random.between(300, 1200), height: random.between(220, 630) };
				const counts = { units: random.between(0, MAX_UNITS), heroes: random.between(0, MAX_HEROES), cc: random.between(0, MAX_CC), pets: random.chance(0.5) };
				assertLayout(armyPanelLayout(panel, counts), counts);
			}
		});

		it('Should not make cards bigger for more units', function () {
			for (const panel of PANELS) {
				for (const counts of everyCount()) {
					if (counts.units === MAX_UNITS) {
						continue;
					}
					const size = armyPanelLayout(panel, counts).size;
					const moreSize = armyPanelLayout(panel, { ...counts, units: counts.units + 1 }).size;
					assert.isAtMost(moreSize, size, JSON.stringify(counts));
				}
			}
		});

		it('Should split units across lines to fill the panel down', function () {
			const layout = armyPanelLayout(PANELS[0], { units: 13, heroes: 4, cc: 5, pets: true });
			assert.isTrue(layout.fits);
			assert.equal(layout.units.lines, 2);
			assert.equal(layout.units.maxWidth, 7 * (layout.size + CARD_GAP) - CARD_GAP);
		});

		it('Should sum up units that do not fit at the smallest size', function () {
			const layout = armyPanelLayout(PANELS[1], { units: 200, heroes: 4, cc: 5, pets: true });
			assert.isFalse(layout.fits);
			assert.equal(layout.size, MIN_CARD_SIZE);
			const { shown, more } = capped(Array.from({ length: 200 }), layout.units.capacity);
			assert.isAbove(shown.length, 0);
			assert.isAbove(more, 1);
		});
	});
});

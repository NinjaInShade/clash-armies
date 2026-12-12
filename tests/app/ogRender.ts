import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, beforeAll, afterAll, vi } from 'vitest';
import { ArmyModel, type Army, type ArmyUnit, type LiveMetaArmyStats, type LiveMetaListingStats } from '#models/Army.svelte.ts';
import { Server } from '#server/api/Server.ts';
import { db } from '#server/db.ts';
import { OG_HEIGHT, OG_WIDTH, renderJPEG, type OgTemplate } from '#server/og/render.ts';
import { armyTemplate, siteTemplate, townHallTemplate } from '#server/og/templates.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { ARMY_TAGS } from '#shared/utils.ts';
import { assert, SeededRandom } from '../testutil';

// Images and fonts are read as the dev server serves them
vi.mock('$app/server', () => {
	return {
		read(url: string) {
			const pathname = decodeURIComponent(url.split('?')[0]);
			const file = pathname.startsWith('/@fs/') ? pathname.slice('/@fs'.length) : path.join(process.cwd(), pathname);
			return new Response(readFileSync(file));
		},
	};
});

/** Text that's awkward to lay out and draw, for names, usernames, etc... */
const AWKWARD_TEXT = [
	'',
	' ',
	'A',
	'Normal army name',
	'Гидра/дисант супер магов',
	'👨‍👩‍👧‍👦🏳️🧑🏽‍🚀 Army 🔥',
	'جيش التنين ‮evil‬ mixed',
	'龍の軍隊 드래곤 군대',
	'Z' + '̶́҉'.repeat(200),
	Array.from({ length: 32 }, (_, idx) => String.fromCharCode(idx)).join(''),
	'a\uD800b\uDFFFc',
	'W'.repeat(2000),
	'word '.repeat(2000),
	'<script>alert(1)</script><img src=x onerror=1>&amp;&#0;',
	'￾￿\u{10FFFF}',
];
/** Numbers that are awkward to format and fit */
const AWKWARD_NUMBERS = [0, 1, -1, 999, 1000, 99_999, 1_234_567, 2_147_483_647, -2_147_483_648];

/** Asserts it's a whole JPEG, of an OG image's size */
function assertJPEG(data: Buffer, context: string) {
	assert.isAbove(data.length, 1000, context);
	assert.equal(data.readUInt16BE(0), 0xffd8, `Should start a JPEG: ${context}`);
	assert.equal(data.readUInt16BE(data.length - 2), 0xffd9, `Should end a JPEG: ${context}`);

	// Its size is in its "start of frame" segment (see https://en.wikipedia.org/wiki/JPEG#Syntax_and_structure)
	let offset = 2;
	while (offset < data.length) {
		const marker = data.readUInt16BE(offset);
		if (marker === 0xffc0 || marker === 0xffc2) {
			assert.equal(data.readUInt16BE(offset + 5), OG_HEIGHT, `Should be the height of an OG image: ${context}`);
			assert.equal(data.readUInt16BE(offset + 7), OG_WIDTH, `Should be the width of an OG image: ${context}`);
			return;
		}
		offset += 2 + data.readUInt16BE(offset + 2);
	}
	assert.fail(`Should have a start of frame segment: ${context}`);
}

async function assertRenders(template: OgTemplate, context: string) {
	assertJPEG(await renderJPEG(template), context);
}

function chunk<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let idx = 0; idx < items.length; idx += size) {
		chunks.push(items.slice(idx, idx + size));
	}
	return chunks;
}

/**
 * These render images, from armies made up of anything and everything, aiming to catch:
 * - templates that throw for some armies (e.g. one without units)
 * - images that are missing or don't decode
 * - anything that crashes the renderer (which, as Takumi is native/rust, would crash the whole process, failing the run)
 */
describe('OG image rendering', function () {
	let server: Server;
	let gameData: StaticGameData;
	let random: SeededRandom;

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		gameData = server.gameData;
	});

	afterAll(async function () {
		await server.dispose();
	});

	function townHalls() {
		return gameData.townHalls.map((th) => th.level);
	}

	/** An army with anything and everything, valid or not (e.g. too many units for its town hall) */
	function randomArmy(source: Army['source']): Partial<Army> {
		const units: Omit<ArmyUnit, 'id'>[] = [];
		for (const unit of random.some(gameData.units, 30)) {
			units.push({ unitId: unit.id, home: 'armyCamp', amount: random.pick(AWKWARD_NUMBERS.filter((n) => n > 0)) });
		}
		for (const unit of random.some(gameData.units, 12)) {
			units.push({ unitId: unit.id, home: 'clanCastle', amount: random.between(1, 50) });
		}
		const heroes = random.some(gameData.heroes, gameData.heroes.length).map((hero) => hero.name);
		const equipment = heroes.flatMap((hero) =>
			random.some(
				gameData.equipment.filter((eq) => eq.hero === hero),
				3
			)
		);
		const pets = heroes.flatMap((hero) => random.some(gameData.pets, 1).map((pet) => ({ petId: pet.id, hero })));
		return {
			id: random.between(1, 1_000_000),
			source,
			name: random.pick(AWKWARD_TEXT),
			townHall: random.pick(townHalls()),
			units: units.map((unit, idx) => ({ ...unit, id: idx + 1 })),
			equipment: equipment.map((eq, idx) => ({ id: idx + 1, equipmentId: eq.id })),
			pets: pets.map((pet, idx) => ({ ...pet, id: idx + 1 })),
			tags: random.some(ARMY_TAGS, ARMY_TAGS.length),
			hasGuide: random.chance(0.5),
			username: random.chance(0.1) ? undefined : random.pick(AWKWARD_TEXT),
			votes: random.pick(AWKWARD_NUMBERS),
		};
	}

	function randomLiveMeta(townHall: number): LiveMetaArmyStats {
		const battles = random.pick(AWKWARD_NUMBERS.filter((n) => n >= 0));
		const maxListSize = random.between(1, 50);
		return {
			townHall,
			status: random.pick(['candidate', 'listed', 'retired'] as const),
			statusChangedAt: new Date(),
			firstListedAt: random.pick([null, new Date()]),
			rank: random.pick([null, 1, maxListSize, maxListSize + 1]),
			maxListSize,
			windowDays: 7,
			minStatBattles: 10,
			maxBattlesPerPlayer: 3,
			battles,
			threeStars: random.between(0, battles),
			townHallThreeStarRate: random.pick([null, 0, random.next(), 1]),
			usage: random.pick([null, 0, random.next(), 1]),
			legendLeague: random.chance(0.5),
			sameTownHall: { battles, threeStars: random.between(0, battles) },
			players: random.pick(AWKWARD_NUMBERS.filter((n) => n >= 0)),
			avgStars: random.next() * 3,
			avgDestruction: random.pick([0, random.next() * 100, 100]),
			avgDurationSec: random.between(0, 180),
			dailyUsage: Array.from({ length: random.between(0, 7) }, () => random.next()),
			choices: [],
		};
	}

	function randomListingStats(rank: number): LiveMetaListingStats {
		return {
			rank,
			battles: random.pick(AWKWARD_NUMBERS.filter((n) => n >= 0)),
			players: random.pick(AWKWARD_NUMBERS.filter((n) => n >= 0)),
			avgDestruction: random.pick([0, random.next() * 100, 100]),
			legendLeague: random.chance(0.5),
			threeStarRate: random.pick([0, random.next(), 1]),
			townHallThreeStarRate: random.pick([0, random.next(), 1]),
			mostUsed: random.chance(0.5),
			sameTownHallThreeStarRate: random.pick([null, 0, random.next(), 1]),
		};
	}

	describe('Army image', function () {
		it('Should render every unit, hero, equipment and pet', { timeout: 60_000 }, async function () {
			random = new SeededRandom(1);

			// A few at a time, so every image is drawn (and so decodes) without any being summed up in a "+n" card
			const unitChunks = chunk(gameData.units, 10);
			for (const [idx, units] of unitChunks.entries()) {
				const heroes = gameData.heroes.map((hero) => hero.name);
				const hero = heroes[idx % heroes.length];
				const army: Partial<Army> = {
					source: 'user',
					name: `Every unit ${idx}`,
					townHall: Math.max(...townHalls()),
					// Half in its camp, half in its clan castle
					units: units.map((unit, unitIdx) => ({ id: unitIdx + 1, unitId: unit.id, home: unitIdx % 2 ? 'armyCamp' : 'clanCastle', amount: 1 })),
					equipment: gameData.equipment
						.filter((eq) => eq.hero === hero)
						.slice(0, 2)
						.map((eq, eqIdx) => ({ id: eqIdx + 1, equipmentId: eq.id })),
					pets: [{ id: 1, petId: gameData.pets[idx % gameData.pets.length].id, hero }],
				};
				const model = new ArmyModel(gameData, army);
				await assertRenders(armyTemplate({ model, liveMeta: null }), army.name!);
			}
			// Every equipment, as there are more of them than chunks of units
			const equipmentChunks = chunk(gameData.equipment, 8);
			for (const equipment of equipmentChunks) {
				const model = new ArmyModel(gameData, {
					source: 'user',
					name: 'Every equipment',
					townHall: Math.max(...townHalls()),
					equipment: equipment.map((eq, idx) => ({ id: idx + 1, equipmentId: eq.id })),
				});
				await assertRenders(armyTemplate({ model, liveMeta: null }), equipment.map((eq) => eq.name).join(', '));
			}
		});

		it('Should render random community armies', { timeout: 60_000 }, async function () {
			random = new SeededRandom(2);

			for (let idx = 0; idx < 40; idx++) {
				const army = randomArmy('user');
				const model = new ArmyModel(gameData, army);
				await assertRenders(armyTemplate({ model, liveMeta: null }), `community army #${idx} (seed 2)`);
			}
		});

		it('Should render random live meta armies', { timeout: 60_000 }, async function () {
			random = new SeededRandom(3);

			for (let idx = 0; idx < 40; idx++) {
				const army = randomArmy('api');
				const model = new ArmyModel(gameData, army);
				const liveMeta = random.chance(0.9) ? randomLiveMeta(model.townHall) : null;
				await assertRenders(armyTemplate({ model, liveMeta }), `live meta army #${idx} (seed 3)`);
			}
		});

		it('Should render an army without anything', async function () {
			const model = new ArmyModel(gameData, { source: 'user', name: 'Empty', townHall: Math.min(...townHalls()) });
			await assertRenders(armyTemplate({ model, liveMeta: null }), 'empty army');
		});
	});

	describe('Town hall image', function () {
		it('Should render every town hall, with random armies', { timeout: 60_000 }, async function () {
			random = new SeededRandom(4);

			for (const townHall of townHalls()) {
				// Up to (and beyond) the 3 it shows
				const armies = Array.from({ length: random.between(0, 4) }, (_, idx) => {
					const model = new ArmyModel(gameData, { ...randomArmy('api'), townHall });
					return { model, stats: randomListingStats(idx + 1) };
				});
				await assertRenders(townHallTemplate({ townHall, armies }), `town hall ${townHall} (seed 4)`);
			}
		});
	});

	describe('Default image', function () {
		it('Should render with any numbers', { timeout: 60_000 }, async function () {
			for (const count of AWKWARD_NUMBERS) {
				await assertRenders(siteTemplate({ battlesThisWeek: count, trackedPlayers: count }), `${count} battles and players`);
			}
		});
	});
});

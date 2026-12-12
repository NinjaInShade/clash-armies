import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, beforeAll, afterAll } from 'vitest';
import { UnitModel } from '#models/Unit.svelte.ts';
import { Server } from '#server/api/Server.ts';
import { db } from '#server/db.ts';
import { assert, createReq, createUsers, makeData, USER } from '../testutil';

/**
 * NOTE: these don't render images, only check what pages link and when.
 */
describe('Social preview images', function () {
	let server: Server;
	let req: RequestEvent;
	let armyId: number;

	beforeAll(async function () {
		server = new Server(db);
		await server.init();

		await createUsers(server);
		req = createReq(USER, server);

		await server.db.deleteFrom('armies').execute();

		const data = makeData({
			name: 'og image test',
			townHall: 1,
			units: [{ home: 'armyCamp', unitId: UnitModel.requireTroopByName('Barbarian', server.gameData).id, amount: 5 }],
		});
		armyId = await server.army.saveArmy(req, data);
	});

	afterAll(async function () {
		await server.db.deleteFrom('army_votes').execute();
		await server.db.deleteFrom('army_units').execute();
		await server.db.deleteFrom('armies').execute();
		await server.dispose();
	});

	async function requireArmy() {
		const army = await server.army.getArmy(req, armyId);
		if (!army) {
			throw new Error('Expected the test army');
		}
		return army;
	}

	describe('Default image', function () {
		it('Should link the default image with a version', function () {
			assert.match(server.ogImage.defaultImagePath(), /^\/og\/default\.jpg\?v=[0-9a-z.]+$/);
		});
	});

	describe('Army image', function () {
		it("Should link an army's image with a version", async function () {
			const army = await requireArmy();
			const path = server.ogImage.armyImagePath(army);
			assert.match(path, new RegExp(`^/og/armies/${armyId}\\.jpg\\?v=[0-9a-z.-]+$`));
		});

		it("Should change an army's version when its votes change", async function () {
			const before = await requireArmy();
			await server.army.saveVote(req, { armyId, vote: 1 });
			const after = await requireArmy();
			assert.notEqual(server.ogImage.armyImagePath(after), server.ogImage.armyImagePath(before));
		});

		it('Should have no image for an army that does not exist', async function () {
			const image = await server.ogImage.getArmyImage(req, 2_000_000_000, null);
			assert.equal(image, null);
		});
	});

	describe('Town hall image', function () {
		it('Should have no image for a town hall without listed armies', async function () {
			const unlisted = 19;
			assert.notInclude(server.liveMeta.summary.townHalls, unlisted);
			assert.equal(server.ogImage.townHallImagePath(unlisted), null);
			assert.equal(await server.ogImage.getTownHallImage(req, unlisted, null), null);
		});

		it('Should have no image for a town hall below ranked town halls', async function () {
			assert.equal(await server.ogImage.getTownHallImage(req, 6, null), null);
		});
	});
});

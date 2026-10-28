import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, beforeAll, afterAll } from 'vitest';
import { EquipmentModel } from '#models/Equipment.svelte.ts';
import { PetModel } from '#models/Pet.svelte.ts';
import { UnitModel } from '#models/Unit.svelte.ts';
import type { GetArmiesOptions } from '#server/api/ArmyAPI.ts';
import { Server } from '#server/api/Server.ts';
import { db } from '#server/db.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { assert, createReq, createUsers, makeData, USER } from '../testutil';

describe('Army source and signature', function () {
	let server: Server;
	let gameData: StaticGameData;
	let req: RequestEvent;

	let userArmyId: number;
	let apiArmyId: number;

	function buildArmy(name: string) {
		return makeData({
			name,
			townHall: 16,
			units: [
				// At least 10% of TH16's troop capacity (320), so core troops
				{ home: 'armyCamp', unitId: UnitModel.requireTroopByName('Barbarian', gameData).id, amount: 40 },
				{ home: 'armyCamp', unitId: UnitModel.requireTroopByName('Archer', gameData).id, amount: 40 },
				// Under 10%, so not a core troop
				{ home: 'armyCamp', unitId: UnitModel.requireTroopByName('Goblin', gameData).id, amount: 1 },
				// Clan castle troops never count
				{ home: 'clanCastle', unitId: UnitModel.requireTroopByName('Giant', gameData).id, amount: 5 },
			],
			equipment: [{ equipmentId: EquipmentModel.requireByName('Barbarian Puppet', gameData).id }],
			pets: [{ hero: 'Archer Queen', petId: PetModel.requireByName('Lassi', gameData).id }],
		});
	}

	async function getSignature(id: number) {
		const row = await server.db.selectFrom('armies').where('id', '=', id).select('signature').executeTakeFirstOrThrow();
		return row.signature;
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		gameData = server.gameData;

		await createUsers(server);
		req = createReq(USER, server);

		await server.db.deleteFrom('armies').execute();

		userArmyId = await server.army.saveArmy(req, buildArmy('source user army'));
		apiArmyId = await server.army.saveArmy(req, buildArmy('source api army'));
		await server.db.updateTable('armies').where('id', '=', apiArmyId).set({ source: 'api' }).execute();

		server.sitemap.invalidate();
	});

	afterAll(async function () {
		await server.db.deleteFrom('saved_armies').execute();
		await server.db.deleteFrom('army_units').execute();
		await server.db.deleteFrom('armies').execute();
		await server.dispose();
	});

	describe('Listings', function () {
		// Every option the community army listing pages use
		const listings: [string, () => GetArmiesOptions][] = [
			['default', () => ({})],
			['popular', () => ({ sort: 'score' })],
			['town hall', () => ({ townHall: 16, sort: 'score' })],
			['troop', () => ({ units: [UnitModel.requireTroopByName('Barbarian', gameData).id], sort: 'score' })],
			['hero', () => ({ hero: 'Barbarian King', sort: 'score' })],
			['equipment', () => ({ equipments: [EquipmentModel.requireByName('Barbarian Puppet', gameData).id], sort: 'score' })],
			['pet', () => ({ pets: [PetModel.requireByName('Lassi', gameData).id], sort: 'score' })],
			['user', () => ({ username: USER.username })],
			['search', () => ({ search: 'source' })],
			['paginated', () => ({ page: 1, limit: 10 })],
		];

		for (const [name, options] of listings) {
			it(`should not list API armies (${name})`, async function () {
				const { armies, total } = await server.army.getArmies(req, options());
				const ids = armies.map((army) => army.id);
				assert.include(ids, userArmyId);
				assert.notInclude(ids, apiArmyId);
				assert.strictEqual(total, 1);
			});
		}

		it('should still get an API army by its id', async function () {
			const army = await server.army.getArmy(req, apiArmyId);
			assert.strictEqual(army?.id, apiArmyId);
		});

		it('should still list bookmarked API armies', async function () {
			await server.army.bookmark(req, apiArmyId);
			const { armies } = await server.army.getSavedArmies(req, { username: USER.username });
			assert.deepEqual(
				armies.map((army) => army.id),
				[apiArmyId]
			);
		});
	});

	describe('Signature', function () {
		const SIGNATURE = 'v1:th16:c0,1';

		it('should compute the signature on create', async function () {
			const armySignature = await getSignature(userArmyId);
			assert.strictEqual(armySignature, SIGNATURE);
		});

		it('should recompute the signature on edit', async function () {
			const data = buildArmy('source user army edited');
			data.id = userArmyId;
			data.units = (data.units as { unitId: number }[]).filter((unit) => unit.unitId !== UnitModel.requireTroopByName('Archer', gameData).id);

			{
				await server.army.saveArmy(req, data);
				const armySignature = await getSignature(userArmyId);
				assert.strictEqual(armySignature, 'v1:th16:c0');
			}

			{
				await server.army.saveArmy(req, { ...buildArmy('source user army'), id: userArmyId });
				const armySignature = await getSignature(userArmyId);
				assert.strictEqual(armySignature, SIGNATURE);
			}
		});

		it('should backfill missing and outdated signatures on startup', async function () {
			const updatedTime = new Date('2020-01-01T00:00:00Z');
			await server.db.updateTable('armies').where('id', '=', userArmyId).set({ signature: null, updatedTime }).execute();
			await server.db.updateTable('armies').where('id', '=', apiArmyId).set({ signature: 'v0:th16:h:c', updatedTime }).execute();

			await server.army.init();

			for (const id of [userArmyId, apiArmyId]) {
				const row = await server.db.selectFrom('armies').where('id', '=', id).select(['signature', 'updatedTime']).executeTakeFirstOrThrow();
				assert.strictEqual(row.signature, SIGNATURE);
				// Should *not* touch `updatedTime` as it was a "system edit"
				assert.strictEqual(row.updatedTime?.getTime(), updatedTime.getTime());
			}
		});
	});
});

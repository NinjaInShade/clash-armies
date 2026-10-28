import type { RequestEvent } from '@sveltejs/kit';
import { describe, it, beforeAll, afterAll, afterEach } from 'vitest';
import { UnitModel } from '#models/Unit.svelte.ts';
import { Server } from '#server/api/Server.ts';
import { SYSTEM_USER } from '#server/api/UserAPI.ts';
import { db } from '#server/db.ts';
import type { StaticGameData } from '#shared/gameData.ts';
import { assert, createReq, createUsers, makeData, USER, USER_2, USER_ADMIN } from '../testutil';

describe('System user', function () {
	let server: Server;
	let gameData: StaticGameData;
	let req: RequestEvent;
	let req2: RequestEvent;
	let reqAdmin: RequestEvent;

	let apiArmyId: number;

	function armyData(name: string) {
		return makeData({
			name,
			townHall: 1,
			units: [{ home: 'armyCamp', unitId: UnitModel.requireTroopByName('Barbarian', gameData).id, amount: 5 }],
		});
	}

	async function notificationsFor(userId: number) {
		return server.db.selectFrom('army_notifications').where('recipientId', '=', userId).selectAll().execute();
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		gameData = server.gameData;

		await createUsers(server);
		req = createReq(USER, server);
		req2 = createReq(USER_2, server);
		reqAdmin = createReq(USER_ADMIN, server);

		await server.db.deleteFrom('armies').execute();

		// API armies are only made by the listing job, so fake one
		apiArmyId = await server.army.saveArmy(req, armyData('system user api army'));
		await server.db.updateTable('armies').where('id', '=', apiArmyId).set({ source: 'api', createdBy: server.systemUserId }).execute();
		server.sitemap.invalidate();
	});

	afterEach(async function () {
		await server.db.deleteFrom('army_comments').execute();
		await server.db.deleteFrom('army_notifications').execute();
	});

	afterAll(async function () {
		await server.db.deleteFrom('army_units').execute();
		await server.db.deleteFrom('armies').execute();
		await server.dispose();
	});

	it('should exist after migrating, and be looked up on startup', async function () {
		const row = await server.db.selectFrom('users').where('id', '=', server.systemUserId).selectAll().executeTakeFirstOrThrow();
		assert.include(row, { googleId: SYSTEM_USER.googleId, username: SYSTEM_USER.username });
	});

	it('should own API armies', async function () {
		const army = await server.army.getArmy(req, apiArmyId);
		assert.include(army, { source: 'api', createdBy: server.systemUserId, username: SYSTEM_USER.username });
	});

	it('should not be notified of comments on its armies', async function () {
		await server.army.saveComment(req, { armyId: apiArmyId, comment: 'Comment...', replyTo: null });
		assert.lengthOf(await notificationsFor(server.systemUserId), 0);
	});

	it('should still notify the commenter being replied to on its armies', async function () {
		const commentId = await server.army.saveComment(req, { armyId: apiArmyId, comment: 'Comment...', replyTo: null });
		await server.army.saveComment(req2, { armyId: apiArmyId, comment: 'Reply...', replyTo: commentId });
		assert.lengthOf(await notificationsFor(server.systemUserId), 0);
		const notifications = await notificationsFor(USER.id);
		assert.lengthOf(notifications, 1);
		assert.include(notifications[0], { type: 'comment-reply', triggeringUserId: USER_2.id });
	});

	it('should not let anyone edit or delete its armies, admins included', async function () {
		const data = { ...armyData('api army edited'), id: apiArmyId };
		await assert.throwsAsync(() => server.army.saveArmy(reqAdmin, data), "Live Meta armies can't be edited");
		await assert.throwsAsync(() => server.army.deleteArmy(reqAdmin, apiArmyId), "Live Meta armies can't be deleted");

		const army = await server.army.getArmy(req, apiArmyId);
		assert.strictEqual(army?.name, 'system user api army');
	});

	it('should reserve every system username, in any case', async function () {
		for (const username of [SYSTEM_USER.username, 'system:other', 'System:API-Battles']) {
			await assert.throwsAsync(() => server.user.saveUser(req, { id: USER.id, username, playerTag: null }), 'This username is reserved');
		}
	});

	it('should not have its profile in the sitemap', async function () {
		const xml = await server.sitemap.getSitemap();
		assert.notInclude(xml, `/users/${encodeURIComponent(SYSTEM_USER.username)}`);
		assert.notInclude(xml, `/users/${SYSTEM_USER.username}`);
	});
});

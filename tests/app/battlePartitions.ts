import { sql } from 'kysely';
import { describe, it, beforeAll, afterAll } from 'vitest';
import { Server } from '#server/api/Server.ts';
import { maintainBattlePartitions, partitionName, getPartitions, rebuildFinishedBattlePartition } from '#server/clash/battlePartitions.ts';
import { db } from '#server/db.ts';
import { assert } from '../testutil';

describe('Battle partitions', function () {
	let server: Server;

	const ATTACKER_TAG = '#PARTITION1';
	const DAY_MS = 24 * 60 * 60 * 1000;

	/** Start of the month `months` after the current (UTC) one */
	function month(months: number) {
		const now = new Date();
		return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, 1));
	}

	async function countRows(partition: string) {
		const { rows } = await sql<{ count: number }>`
			SELECT COUNT(*) AS count FROM api_battles PARTITION (${sql.raw(partition)}) WHERE attackerTag = ${ATTACKER_TAG}
		`.execute(server.db);
		return rows[0].count;
	}

	async function insertBattle(battleAt: Date) {
		await server.db
			.insertInto('api_battles')
			.values({
				attackerTag: ATTACKER_TAG,
				battleAt,
				defenderTag: '#DEFENDER',
				shareCode: 'H0-1-2-7_U7x10-109x5-132x2_S9x2-120x3',
				attackerTh: 18,
				defenderTh: 18,
				battleType: 2,
				stars: 3,
				destruction: 100,
				durationSec: 142,
			})
			.execute();
	}

	/** Partitions must be consecutive months, each one's bound the start of the next, ending with `pmax` */
	async function assertContinuous() {
		const partitions = await getPartitions(server.db);
		const pmax = partitions[partitions.length - 1];
		assert.deepEqual(pmax, { name: 'pmax', end: null });
		const monthly = partitions.slice(0, -1);
		for (let i = 1; i < monthly.length; i++) {
			assert.strictEqual(monthly[i].name, partitionName(new Date(monthly[i - 1].end!)));
		}
	}

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
	});

	afterAll(async function () {
		await server.db.deleteFrom('api_battles').where('attackerTag', '=', ATTACKER_TAG).execute();
		await server.dispose();
	});

	it('should create the current and next 2 months on startup', async function () {
		const names = (await getPartitions(server.db)).map((p) => p.name);
		assert.deepEqual(names, [...[0, 1, 2].map((months) => partitionName(month(months))), 'pmax']);
		await assertContinuous();
	});

	it('should do nothing when the partitions already exist', async function () {
		const before = await getPartitions(server.db);
		assert.deepEqual(await maintainBattlePartitions(server.db), []);
		assert.deepEqual(await getPartitions(server.db), before);
	});

	it('should roll over to new months without gaps', async function () {
		// E.g. the server being off for a few months
		const created = await maintainBattlePartitions(server.db, month(5));
		assert.deepEqual(
			created,
			[3, 4, 5, 6, 7].map((months) => partitionName(month(months)))
		);
		await assertContinuous();
	});

	it('should keep new battles out of pmax', async function () {
		const battleAt = new Date(month(7).getTime() + 12 * 60 * 60 * 1000);
		await insertBattle(battleAt);

		assert.strictEqual(await countRows(partitionName(month(7))), 1);
		assert.strictEqual(await countRows('pmax'), 0);
	});

	it('should split months exactly at midnight UTC', async function () {
		await insertBattle(new Date(month(7).getTime() - 1000));
		await insertBattle(month(6));

		// Both the first and the last second of month 6 belong to it
		assert.strictEqual(await countRows(partitionName(month(6))), 2);
	});

	it('should move battles out of pmax when it falls behind', async function () {
		await insertBattle(month(9));
		assert.strictEqual(await countRows('pmax'), 1);

		await maintainBattlePartitions(server.db, month(7));

		assert.strictEqual(await countRows(partitionName(month(9))), 1);
		assert.strictEqual(await countRows('pmax'), 0);
		await assertContinuous();
	});

	it('should not rebuild a month until a day after it ends', async function () {
		assert.strictEqual(await rebuildFinishedBattlePartition(server.db, month(1)), null);
	});

	it('should only rebuild each finished month once', async function () {
		const now = new Date(month(1).getTime() + DAY_MS);
		assert.strictEqual(await rebuildFinishedBattlePartition(server.db, now), partitionName(month(0)));
		assert.strictEqual(await rebuildFinishedBattlePartition(server.db, now), null);
	});

	it('should rebuild one month per call, oldest first, keeping its battles', async function () {
		const now = new Date(month(8).getTime() + DAY_MS);
		const rebuilt: string[] = [];
		for (let name; (name = await rebuildFinishedBattlePartition(server.db, now));) {
			rebuilt.push(name);
		}

		assert.deepEqual(
			rebuilt,
			[1, 2, 3, 4, 5, 6, 7].map((months) => partitionName(month(months)))
		);
		assert.strictEqual(await countRows(partitionName(month(6))), 2);
		assert.strictEqual(await countRows(partitionName(month(7))), 1);
		await assertContinuous();
	});
});

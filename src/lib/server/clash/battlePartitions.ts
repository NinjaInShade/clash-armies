import { sql } from 'kysely';
import type { Database } from '#server/db.ts';
import { logger } from '#server/logger.ts';
import { DAY } from '#shared/utils.ts';

const log = logger('clash-armies:battle-partitions');

/** How many months after the current one always have their own `api_battles` partition */
const MONTHS_AHEAD = 2;

/**
 * How long after a month ends before its partition is rebuilt (see {@link rebuildFinishedBattlePartition}),
 * so battles polled late (e.g. from just before midnight) are already in it.
 */
const REBUILD_DELAY_MS = DAY;

/** UTC hour to rebuild finished partitions at, as it pauses battle collection briefly */
export const BATTLE_PARTITION_REBUILD_HOUR = 4;

/**
 * Keeps monthly `api_battles` partitions created from the current month up to {@link MONTHS_AHEAD} months after it.
 * MariaDB doesn't automatically create new partitions so we do it ourselves.
 *
 * The table is created with only `pmax`, so the first run (on startup) creates every partition.
 *
 * Partitions are split off `pmax`, which is instant while `pmax` is empty.
 * If it isn't (e.g. the server was down for months...), its rows are moved into the new partitions.
 *
 * Idempotent, so safe to run as often as needed.
 *
 * @returns the names of the partitions created.
 */
export async function maintainBattlePartitions(db: Database, now = new Date()): Promise<string[]> {
	const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
	const target = addMonths(monthStart, MONTHS_AHEAD + 1);
	const firstStart = (await getUpperBound(db)) ?? monthStart;

	const created: string[] = [];
	const definitions: string[] = [];
	for (let start = firstStart; start < target; start = addMonths(start, 1)) {
		const name = partitionName(start);

		// NOTE: partition bounds expect unix seconds.
		const nextDate = addMonths(start, 1);
		const nextDateSecs = +nextDate / 1000;

		created.push(name);
		definitions.push(`PARTITION ${name} VALUES LESS THAN (${nextDateSecs})`);
	}

	if (definitions.length === 0) {
		return [];
	}

	// oxfmt-ignore
	await sql.raw(`
		ALTER TABLE api_battles
		REORGANIZE PARTITION pmax INTO (${definitions.join(', ')},
		PARTITION pmax VALUES LESS THAN (MAXVALUE))
	`).execute(db);

	log.info(`Created API battle partitions: ${created.join(', ')}`);

	return created;
}

/**
 * Rebuilds the oldest finished month's `api_battles` partition that hasn't been rebuilt yet.
 *
 * Battles are inserted out of key order, so pages are left ~50-70% full. Rebuilding packs a month that won't change again.
 * Results are about 2x smaller on disk, measured with made up battles, as partitions are page compressed.
 *
 * Writes to `api_battles` will be blocked while this runs (reads are fine), so only one month is rebuilt per call.
 * Any API battle inserts in the meantime wait for it to finish.
 *
 * Rebuilt months are recorded in `api_battle_partition_rebuilds`, so each is only rebuilt once.
 *
 * @returns the name of the partition rebuilt, or `null` if there was nothing to rebuild.
 */
export async function rebuildFinishedBattlePartition(db: Database, now = new Date()): Promise<string | null> {
	const partitions = await getPartitions(db);
	const rebuilt = await db.selectFrom('api_battle_partition_rebuilds').select('name').execute();
	const rebuiltNames = new Set(rebuilt.map((row) => row.name));

	// Partitions are in order, so this is the oldest
	const partition = partitions.find((partition) => {
		return partition.end !== null && partition.end <= +now - REBUILD_DELAY_MS && !rebuiltNames.has(partition.name);
	});
	if (!partition) {
		return null;
	}

	const t0 = performance.now();
	await sql.raw(`ALTER TABLE api_battles REBUILD PARTITION ${partition.name}`).execute(db);
	await db.insertInto('api_battle_partition_rebuilds').values({ name: partition.name }).execute();

	const t1 = performance.now();
	const duration = Math.ceil(t1 - t0);

	log.info(`Rebuilt API battle partition ${partition.name} in ${duration}ms`);

	return partition.name;
}

/**
 * The upper bound of the last partition before `pmax` (i.e. the start of the first month without its own partition).
 *
 * Returns `null` if there are no monthly partitions yet.
 */
async function getUpperBound(db: Database) {
	const partitions = await getPartitions(db);

	// Partitions are in order, with `pmax` last
	const end = partitions.findLast((partition) => partition.end !== null)?.end;
	return end ? new Date(end) : null;
}

/**
 * Return all battle partitions, in order (`pmax` last).
 *
 * @returns array of partition names and their (exclusive) upper bounds in
 * unix milliseconds - i.e. the start of the next month, or null for `pmax`.
 */
export async function getPartitions(db: Database) {
	// descriptions are unix seconds (or 'MAXVALUE' for `pmax`)
	const { rows } = await sql<{ name: string; end: number | null }>`
		SELECT
			PARTITION_NAME AS name,
			CAST(NULLIF(PARTITION_DESCRIPTION, 'MAXVALUE') AS UNSIGNED) * 1000 AS end
		FROM information_schema.PARTITIONS
		WHERE TABLE_SCHEMA = DATABASE()
			AND TABLE_NAME = 'api_battles'
		ORDER BY PARTITION_ORDINAL_POSITION
	`.execute(db);

	return rows;
}

/**
 * Name of the partition holding the month starting at `start`.
 *
 * @example `p2026_10` for the partition holding October 2026
 */
export function partitionName(start: Date) {
	return `p${start.getUTCFullYear()}_${String(start.getUTCMonth() + 1).padStart(2, '0')}`;
}

function addMonths(date: Date, months: number) {
	return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
}

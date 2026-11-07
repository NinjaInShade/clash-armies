import { sql } from 'kysely';
import type { Server } from '#server/api/Server.ts';
import { DEFAULT_API_ARMY_CONFIG, scoreArchetypes, type LiveMetaConfig, type ArchetypeAggregateRow } from '#server/clash/archetypeScoring.ts';
import { logger, type Logger } from '#server/logger.ts';
import { DAY, formatDuration } from '#shared/utils.ts';

/**
 * Live Meta API, dealing with armies made from collected API battles (i.e. `armies.source = 'api'`).
 */
export class LiveMetaAPI {
	public config: LiveMetaConfig;

	private server: Server;
	private log: Logger;

	constructor(server: Server) {
		this.server = server;
		this.log = logger('clash-armies:live-meta');
		this.config = structuredClone(DEFAULT_API_ARMY_CONFIG);
	}

	/**
	 * Scores every archetype with "pro" battles in the window (see {@link scoreArchetypes}).
	 */
	public async scoreArchetypes(now = new Date()) {
		const t0 = performance.now();

		const rows = await this.getArchetypeAggregates(this.config, now);
		const scores = scoreArchetypes(rows, this.config);

		const t1 = performance.now();
		const duration = formatDuration(t1 - t0);
		this.log.debug(`Scored archetypes from ${rows.length} aggregate rows in ${duration}`);

		return scores;
	}

	/**
	 * Battle totals per archetype, over the battles that count (see {@link countedBattles}), from totals per player.
	 */
	public async getArchetypeAggregates(config: LiveMetaConfig, now = new Date()): Promise<ArchetypeAggregateRow[]> {
		const { rows } = await sql<Record<keyof ArchetypeAggregateRow, string | number>>`
			SELECT
				g.archetypeId,
				g.townHall,
				g.battles,
				g.threeStars,
				g.sameThBattles,
				g.sameThThreeStars,
				g.destructionSum,
				g.durationSum,
				g.players,
				g.playerThreeStarRateSum
			FROM (
				SELECT
					archetypeId,
					MAX(townHall) AS townHall,
					SUM(battles) AS battles,
					SUM(threeStars) AS threeStars,
					SUM(sameThBattles) AS sameThBattles,
					SUM(sameThThreeStars) AS sameThThreeStars,
					SUM(destructionSum) AS destructionSum,
					SUM(durationSum) AS durationSum,
					COUNT(*) AS players,
					-- As a double, as dividing integers gives a decimal with only 4 places
					SUM(CAST(threeStars AS DOUBLE) / battles) AS playerThreeStarRateSum
				FROM (
					SELECT
						archetypeId,
						attackerTag,
						-- The same for every battle of an archetype (it's part of the signature), so no join is needed for it
						MAX(attackerTh) AS townHall,
						COUNT(*) AS battles,
						SUM(stars = 3) AS threeStars,
						SUM(defenderTh = attackerTh) AS sameThBattles,
						SUM(defenderTh = attackerTh AND stars = 3) AS sameThThreeStars,
						SUM(destruction) AS destructionSum,
						SUM(durationSec) AS durationSum
					FROM ${countedBattles(config, now)}
					GROUP BY archetypeId, attackerTag
				) p
				GROUP BY archetypeId
			) g
		`.execute(this.server.db);

		// NOTE: SUMs come back as strings
		return rows.map((row) => ({
			archetypeId: +row.archetypeId,
			townHall: +row.townHall,
			battles: +row.battles,
			threeStars: +row.threeStars,
			sameThBattles: +row.sameThBattles,
			sameThThreeStars: +row.sameThThreeStars,
			destructionSum: +row.destructionSum,
			durationSum: +row.durationSum,
			players: +row.players,
			playerThreeStarRateSum: +row.playerThreeStarRateSum,
		}));
	}
}

/**
 * The battles that count, as a derived table to select from - the window's "pro" battles (see {@link proBattles}),
 * at most `maxBattlesPerPlayer` per player and archetype (their most recent), optionally of one archetype only.
 */
function countedBattles(config: LiveMetaConfig, now: Date, archetypeId?: number) {
	const ofArchetype = archetypeId === undefined ? sql`` : sql`AND archetypeId = ${archetypeId}`;
	return sql`(
		SELECT * FROM (
			SELECT
				*,
				ROW_NUMBER() OVER (
					PARTITION BY archetypeId, attackerTag
					ORDER BY battleAt DESC
				) AS playerBattle
			FROM api_battles
			WHERE ${proBattles(config, now)} ${ofArchetype}
		) ranked
		WHERE playerBattle <= ${config.maxBattlesPerPlayer}
	) counted`;
}

/**
 * Conditions for the window's "pro" battles - those at or above their town hall's tier floor, and not hitting a lower town hall.
 */
function proBattles(config: LiveMetaConfig, now: Date) {
	const windowStart = new Date(+now - config.windowDays * DAY);

	const floors = Object.entries(config.proTierFloors).map(([townHall, floor]) => {
		return sql`WHEN ${+townHall} THEN leagueTier >= ${floor}`;
	});
	// NULL tiers fail the comparison, so they only count at town halls without a floor
	const aboveFloor = floors.length ? sql`CASE attackerTh ${sql.join(floors, sql` `)} ELSE TRUE END` : sql`TRUE`;

	return sql`battleAt >= ${windowStart} AND battleAt <= ${now}
		AND archetypeId IS NOT NULL
		AND defenderTh >= attackerTh
		AND ${aboveFloor}`;
}

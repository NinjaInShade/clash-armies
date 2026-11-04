import { sql } from 'kysely';
import type { Server } from '#server/api/Server.ts';
import type { BattleCollectorConfig } from '#server/clash/BattleCollector.ts';
import { ClashAPIError, isTargetError, type LeagueGroupRef, type Player } from '#server/clash/ClashAPI.ts';
import { logger, type Logger } from '#server/logger.ts';
import { DAY, WEEK, formatDuration, townHallQuota } from '#shared/utils.ts';

/**
 * A player who might be worth tracking, with what's known about them before fetching their profile.
 */
type Candidate = {
	tag: string;
	/** Their (likely) league tier, if known */
	tier: number | null;
	/** Their town hall, if known */
	townHall: number | null;
	/** Their trophies, if known (in the same terms as their profile's, so league group trophies don't count) */
	trophies: number | null;
	/** A guess at their town hall when it isn't known (e.g. that of a player in the same league group), only used for ordering */
	likelyTownHall: number | null;
};

type KnownClan = {
	tag: string;
	/** Town hall of the player it was seen on */
	townHall: number;
};

type KnownLeagueGroup = {
	ref: LeagueGroupRef;
	/** A player in the group, needed to read it */
	playerTag: string;
	townHall: number;
	tier: number;
	seenAt: number;
};

/**
 * What a discovery run did.
 */
export type DiscoverySummary = {
	/** When it finished */
	at: Date;
	durationMs: number;
	/** Players untracked for not attacking */
	untracked: number;
	/** Players untracked for being over their town hall's quota */
	trimmed: number;
	candidates: number;
	/** Players tracked into free slots */
	added: number;
	/** Players tracked in place of a lower ranked one */
	replaced: number;
	/** Slots still free across every town hall */
	freeSlots: number;
};

/**
 * A town hall's tracked players, kept in line with `api_players` during a run.
 */
type TownHallSlots = {
	quota: number;
	/**
	 * Lowest tier tracked, null for any tier.
	 *
	 * The town hall's tier floor for counted battles (see `LiveMetaConfig.proTierFloors`), as
	 * players below it cost requests and storage while none of their battles count.
	 */
	minTier: number | null;
	/**
	 * Lowest tier first, then fewest trophies, then most recently added.
	 *
	 * Order is effectively who will be replaced or trimmed first.
	 */
	players: TrackedPlayer[];
};

type TrackedPlayer = { tag: string; tier: number; trophies: number };

/**
 * How long a league group seen on a profile is assumed current.
 *
 * Groups are weekly, and only a player's current group can be read, so older ones likely fail.
 */
const LEAGUE_GROUP_MAX_AGE = DAY;

/** How long a player turned away isn't checked again, so the same players don't use up every run's profile checks */
const REJECTED_PLAYER_TTL = DAY;

/** How far back defenses are searched for attackers to track */
const DEFENSE_ATTACKERS_WINDOW = DAY * 2;

/**
 * How long before a clan's members are read again.
 *
 * Members change slowly, and its members' profiles bring it up again daily.
 */
const CLAN_REREAD_AFTER = WEEK;

/**
 * Keeps each town hall's tracked players (`api_players`) filled to its quota, concentrated on its top tiers.
 *
 * Each run:
 * 1. Untrack players who stopped attacking, and trims town halls over their quota (lowest tiers first).
 * 2. Find candidates - attackers seen in tracked players' defenses, members of tracked players' league groups and clans, and location rankings.
 * 3. Check candidates' profiles, emptiest town halls first, then highest tiers.
 *    A candidate is tracked if their town hall has room, or replaces its lowest player if they're in a higher tier (see {@link outranks}).
 *    Candidates below their town hall's tier floor are never tracked (see {@link TownHallSlots.minTier}).
 *
 * Replacing (rather than a minimum tier per town hall) keeps every town hall at its own top tiers without knowing in advance which tiers each one reaches.
 * Tier floors only rule out players whose battles wouldn't count anyway, which otherwise fill a town hall's free slots
 * on a fresh start (league groups and defenses lead to players in the tiers already tracked, so it climbs slowly).
 *
 * Lower town halls are reached through clans, which mix town halls (rankings, and Legend I's opponents, are almost all the
 * newest town hall, and Legend I has no league groups). From there, league groups and defenses follow each town hall's tiers.
 *
 * Every step is bounded (see {@link BattleCollectorConfig}).
 */
export class PlayerDiscovery {
	private server: Server;
	private config: BattleCollectorConfig;
	private log: Logger;

	/** League groups seen on profiles, by group tag (read once, then forgotten) */
	private leagueGroups = new Map<string, KnownLeagueGroup>();

	/** Clans seen on profiles, by clan tag (read once, then forgotten until seen again) */
	private clans = new Map<string, KnownClan>();
	/** Clan tag -> when its members were last read, so it isn't read again for {@link CLAN_REREAD_AFTER} */
	private clansRead = new Map<string, number>();

	/** Player tag -> when they may be checked again */
	private rejected = new Map<string, number>();

	/** Country location IDs, read once (rankings are read for a few each run, in turn) */
	private countryIds: number[] | null = null;
	private nextCountry = 0;

	constructor(server: Server, config: BattleCollectorConfig) {
		this.server = server;
		this.config = config;
		this.log = logger('clash-armies:discovery');
	}

	/**
	 * Remembers a player's league group and clan, so their members can be discovered.
	 *
	 * Called with every profile fetched, including candidates turned away, since their groups and clans can still hold players worth tracking.
	 */
	public rememberProfile(player: Player) {
		if (player.leagueGroup) {
			this.leagueGroups.set(player.leagueGroup.tag, {
				ref: player.leagueGroup,
				playerTag: player.tag,
				townHall: player.townHall,
				tier: player.leagueTier.tier,
				seenAt: Date.now(),
			});
		}
		if (player.clanTag && !this.clansRead.has(player.clanTag)) {
			this.clans.set(player.clanTag, { tag: player.clanTag, townHall: player.townHall });
		}
	}

	/**
	 * Runs discovery once.
	 *
	 * @throws {ClashAPIError} on failures that aren't about a single player or group (e.g. maintenance, or a bad token)
	 */
	public async run(): Promise<DiscoverySummary> {
		const t0 = performance.now();

		const untracked = await this.untrackInactive();
		const slots = await this.loadSlots();
		const trimmed = await this.trimToQuotas(slots);

		const candidates = await this.findCandidates(slots);
		const { added, replaced } = await this.admit(candidates, slots);

		const freeSlots = slots.values().reduce((sum, { quota, players }) => {
			return sum + Math.max(0, quota - players.length);
		}, 0);

		const t1 = performance.now();
		const durationMs = t1 - t0;
		const duration = formatDuration(durationMs);
		this.log.info(`Tracked ${added} new players and replaced ${replaced} with higher ranked ones, from ${candidates.length} candidates`);
		this.log.info(`${freeSlots} slots still free (untracked ${untracked} inactive, ${trimmed} over quota) in ${duration}`);

		return { at: new Date(), durationMs, untracked, trimmed, candidates: candidates.length, added, replaced, freeSlots };
	}

	/**
	 * Untrack players without an attack in {@link BattleCollectorConfig.inactiveAfter}.
	 *
	 * Only players tracked for at least that long and polled recently count, so their battles are known to be up to date.
	 * This prevents players being judged as inactive if the server was down for a while.
	 *
	 * @returns number of players untracked
	 */
	private async untrackInactive() {
		const now = Date.now();
		const inactiveSince = new Date(now - this.config.inactiveAfter);
		const polledSince = new Date(now - this.config.idlePollInterval);

		const result = await this.server.db
			.deleteFrom('api_players')
			.where('addedTime', '<', inactiveSince)
			.where('lastPolledAt', '>', polledSince)
			.where((eb) =>
				eb.not(
					eb.exists(
						eb
							.selectFrom('api_battles')
							.select(sql`1`.as('found'))
							.whereRef('api_battles.attackerTag', '=', 'api_players.tag')
							// Bounded, so only recent partitions are searched
							.where('api_battles.battleAt', '>', inactiveSince)
					)
				)
			)
			.executeTakeFirst();

		return Number(result.numDeletedRows);
	}

	/**
	 * Every tracked town hall's quota and players, plus any other town hall players are at (with a quota of 0, to be trimmed).
	 *
	 * Players without a town hall yet aren't included, as they're only ever briefly unknown.
	 */
	private async loadSlots() {
		const slots = new Map<number, TownHallSlots>();

		const quotas = this.config.townHallQuotas;
		const floors = this.server.liveMeta.config.proTierFloors;

		const newSlots = (townHall: number): TownHallSlots => {
			return { quota: townHallQuota(quotas, townHall), minTier: floors[townHall] ?? null, players: [] };
		};

		const townHalls = new Set([...this.server.gameData.index.townHalls.levels, ...Object.keys(quotas).map(Number)]);
		for (const townHall of townHalls) {
			slots.set(townHall, newSlots(townHall));
		}

		const rows = await this.server.db
			.selectFrom('api_players')
			.where('townHall', 'is not', null)
			.select(['tag', 'townHall', 'leagueTier', 'trophies'])
			.$narrowType<{ townHall: number }>()
			.orderBy('leagueTier', 'asc')
			.orderBy('trophies', 'asc')
			.orderBy('addedTime', 'desc')
			.execute();

		for (const row of rows) {
			// Newer than the game data, i.e. a new town hall just released
			const slot = slots.getOrInsertComputed(row.townHall, newSlots);
			slot.players.push({ tag: row.tag, tier: row.leagueTier ?? -1, trophies: row.trophies ?? -1 });
		}

		return slots;
	}

	/**
	 * Untrack players at town halls over their quota (lowest first, see {@link TownHallSlots.players}).
	 *
	 * Happens when players upgrade their town hall, or quotas are lowered.
	 *
	 * @returns number of players untracked
	 */
	private async trimToQuotas(slots: Map<number, TownHallSlots>) {
		const playerTagsToUntrack = Array.from(
			slots.values().flatMap(({ quota, players }) => {
				const trimAmount = Math.max(0, players.length - quota);
				return players.splice(0, trimAmount).map((player) => player.tag);
			})
		);

		if (playerTagsToUntrack.length) {
			await this.server.db.deleteFrom('api_players').where('tag', 'in', playerTagsToUntrack).execute();
		}

		return playerTagsToUntrack.length;
	}

	/**
	 * Finds players worth checking (excluding those already tracked or recently turned away).
	 *
	 * Finds players in the following order:
	 * - those likely at the emptiest town halls first
	 * - then highest tier first
	 */
	private async findCandidates(slots: Map<number, TownHallSlots>): Promise<Candidate[]> {
		const now = Date.now();
		for (const [tag, until] of this.rejected) {
			if (until <= now) {
				this.rejected.delete(tag);
			}
		}

		const tracked = new Set(slots.values().flatMap(({ players }) => players.map((player) => player.tag)));
		const candidates = new Map<string, Candidate>();

		const addCandidate = (candidate: Candidate) => {
			const { tag } = candidate;
			if (!tracked.has(tag) && !this.rejected.has(tag) && !candidates.has(tag)) {
				candidates.set(tag, candidate);
			}
		};
		const candidateNeeded = (candidate: Candidate) => {
			return this.need(slots, candidate.townHall ?? candidate.likelyTownHall);
		};

		for (const candidate of await this.findDefenseAttackers(slots)) {
			addCandidate(candidate);
		}
		for (const candidate of await this.findLeagueGroupMembers(slots)) {
			addCandidate(candidate);
		}
		for (const candidate of await this.findClanMembers(slots)) {
			addCandidate(candidate);
		}
		for (const candidate of await this.findRankedPlayers()) {
			addCandidate(candidate);
		}

		return Array.from(candidates.values()).toSorted((a, b) => {
			return candidateNeeded(b) - candidateNeeded(a) || (b.tier ?? -1) - (a.tier ?? -1) || (b.trophies ?? -1) - (a.trophies ?? -1);
		});
	}

	/**
	 * Untracked players who attacked tracked players recently, most frequent first, for town halls with room.
	 *
	 * Their town hall is known from the battle.
	 * Their tier only for Legend I battles.
	 */
	private async findDefenseAttackers(slots: Map<number, TownHallSlots>): Promise<Candidate[]> {
		const townHalls = Array.from(slots)
			.filter(([_, { quota, players }]) => {
				return players.length < quota;
			})
			.map(([townHall]) => townHall);
		if (!townHalls.length) {
			return [];
		}

		const rows = await this.server.db
			.selectFrom('api_battles')
			// Bounded, so only recent partitions are searched
			.where('battleAt', '>', new Date(Date.now() - DEFENSE_ATTACKERS_WINDOW))
			.where('attackerTh', 'in', townHalls)
			.where('attackerTag', 'not in', (eb) => eb.selectFrom('api_players').select('tag'))
			.groupBy('attackerTag')
			.select((eb) => ['attackerTag', eb.fn.max('attackerTh').as('townHall'), eb.fn.max('leagueTier').as('tier'), eb.fn.countAll<number>().as('battles')])
			.orderBy('battles', 'desc')
			.limit(this.config.maxDefenseAttackers)
			.execute();

		return rows.map((row) => ({ tag: row.attackerTag, townHall: row.townHall, tier: row.tier, trophies: null, likelyTownHall: null }));
	}

	/**
	 * Members of league groups seen recently (players at the emptiest town halls first, then highest tier first).
	 *
	 * Each group is only read once.
	 */
	private async findLeagueGroupMembers(slots: Map<number, TownHallSlots>): Promise<Candidate[]> {
		const now = Date.now();
		for (const [tag, group] of this.leagueGroups) {
			if (now - group.seenAt > LEAGUE_GROUP_MAX_AGE) {
				this.leagueGroups.delete(tag);
			}
		}

		const groups = Array.from(this.leagueGroups.values())
			.toSorted((a, b) => this.need(slots, b.townHall) - this.need(slots, a.townHall) || b.tier - a.tier)
			.slice(0, this.config.maxLeagueGroups);

		const candidates: Candidate[] = [];
		for (const group of groups) {
			this.leagueGroups.delete(group.ref.tag);

			try {
				const { members } = await this.server.clashAPI.getLeagueGroup(group.ref, group.playerTag);
				const membersCandidates = members.map((member) => ({
					tag: member.tag,
					tier: group.tier,
					townHall: null,
					trophies: null,
					likelyTownHall: group.townHall,
				}));
				candidates.push(...membersCandidates);
			} catch (err) {
				// A group that has since ended gives a 500
				if (!isTargetError(err) && !(err instanceof ClashAPIError && err.status === 500)) {
					throw err;
				}
				this.log.debug(`Skipped league group ${group.ref.tag}:`, err);
			}
		}
		return candidates;
	}

	/**
	 * Members of clans seen recently (players at the emptiest town halls first).
	 *
	 * Members' town halls and tiers are given, so only those who could be placed have their profiles checked.
	 */
	private async findClanMembers(slots: Map<number, TownHallSlots>): Promise<Candidate[]> {
		const now = Date.now();
		for (const [tag, readAt] of this.clansRead) {
			if (now - readAt > CLAN_REREAD_AFTER) {
				this.clansRead.delete(tag);
			}
		}

		const clans = Array.from(this.clans.values())
			.toSorted((a, b) => this.need(slots, b.townHall) - this.need(slots, a.townHall))
			.slice(0, this.config.maxClans);

		const candidates: Candidate[] = [];
		for (const clan of clans) {
			this.clans.delete(clan.tag);
			this.clansRead.set(clan.tag, now);

			try {
				const members = await this.server.clashAPI.getClanMembers(clan.tag);
				const membersCandidates = members.map((member) => ({
					tag: member.tag,
					tier: member.leagueTier?.tier ?? null,
					townHall: member.townHall,
					trophies: member.trophies,
					likelyTownHall: null,
				}));
				candidates.push(...membersCandidates);
			} catch (err) {
				if (!isTargetError(err)) {
					throw err;
				}
				this.log.debug(`Skipped clan ${clan.tag}:`, err);
			}
		}
		return candidates;
	}

	/**
	 * Top players of the global rankings, and of a few countries' (taking turns each run).
	 */
	private async findRankedPlayers(): Promise<Candidate[]> {
		// Load available countries, if config allows it, once.
		if (this.countryIds === null && this.config.rankingCountriesPerRun > 0) {
			const locations = await this.server.clashAPI.getLocations();
			this.countryIds = locations.filter((location) => location.isCountry).map((location) => location.id);
		}

		const locations: (number | 'global')[] = ['global'];
		const countryIds = this.countryIds ?? [];
		for (let i = 0; i < Math.min(this.config.rankingCountriesPerRun, countryIds.length); i++) {
			locations.push(countryIds[this.nextCountry % countryIds.length]);
			this.nextCountry = (this.nextCountry + 1) % countryIds.length;
		}

		const candidates: Candidate[] = [];
		for (const location of locations) {
			try {
				const rankings = await this.server.clashAPI.getPlayerRankings(location, this.config.rankingLimit);
				const rankingsCandidates = rankings.map((player) => ({
					tag: player.tag,
					tier: player.leagueTier.tier,
					townHall: null,
					trophies: player.trophies,
					likelyTownHall: null,
				}));
				candidates.push(...rankingsCandidates);
			} catch (err) {
				if (!isTargetError(err)) {
					throw err;
				}
				this.log.debug(`Skipped rankings for location ${location}:`, err);
			}
		}
		return candidates;
	}

	/**
	 * Checks candidates' profiles in order, placing those that fit (see {@link place}),
	 * until {@link BattleCollectorConfig.maxProfileChecks} is reached.
	 *
	 * Candidates who can't be placed whatever their profile says are skipped without a request.
	 */
	private async admit(candidates: Candidate[], slots: Map<number, TownHallSlots>) {
		let checks = 0;
		let added = 0;
		let replaced = 0;

		for (const candidate of candidates) {
			if (checks >= this.config.maxProfileChecks) {
				break;
			}
			if (!this.couldPlace(candidate, slots)) {
				continue;
			}

			checks++;
			let player: Player;
			try {
				player = await this.server.clashAPI.getPlayer(candidate.tag);
			} catch (err) {
				if (!isTargetError(err)) {
					throw err;
				}
				this.reject(candidate.tag);
				continue;
			}
			if (!PlayerDiscovery.isTrackable(player)) {
				this.reject(candidate.tag);
				continue;
			}
			this.rememberProfile(player);

			const placed = await this.place(player, slots);
			if (placed === 'added') {
				added++;
			} else if (placed === 'replaced') {
				replaced++;
			} else {
				this.reject(candidate.tag);
			}
		}

		return { added, replaced };
	}

	/**
	 * Tracks a player if their town hall has room, or in place of its lowest player if they outrank them (see {@link outranks}).
	 *
	 * Never if they're below their town hall's tier floor (see {@link TownHallSlots.minTier}).
	 *
	 * @returns how they were placed, or null if they weren't
	 */
	private async place(player: Player, slots: Map<number, TownHallSlots>): Promise<'added' | 'replaced' | null> {
		const townHall = slots.get(player.townHall);
		if (!townHall || townHall.quota === 0) {
			return null;
		}

		const tracked = { tag: player.tag, tier: player.leagueTier.tier, trophies: player.trophies };
		if (this.belowFloor(tracked, townHall)) {
			return null;
		}
		const full = townHall.players.length >= townHall.quota;
		const lowest = townHall.players[0];
		if (full && (!lowest || !this.outranks(tracked, lowest))) {
			return null;
		}

		await this.server.db.transaction().execute(async (tx) => {
			if (full) {
				await tx.deleteFrom('api_players').where('tag', '=', lowest.tag).execute();
			}
			await tx
				.insertInto('api_players')
				.ignore()
				.values({
					tag: player.tag,
					townHall: player.townHall,
					leagueTier: tracked.tier,
					leagueWeekStart: player.leagueWeekStart,
					trophies: player.trophies,
					profileFetchedAt: new Date(),
				})
				.execute();
		});
		if (full) {
			townHall.players.shift();
		}

		// Kept lowest first, with the newest first among equals
		const index = townHall.players.findIndex((other) => other.tier > tracked.tier || (other.tier === tracked.tier && other.trophies >= tracked.trophies));
		townHall.players.splice(index === -1 ? townHall.players.length : index, 0, tracked);

		return full ? 'replaced' : 'added';
	}

	/**
	 * Whether a candidate could be placed, from what's known before fetching their profile.
	 */
	private couldPlace(candidate: Candidate, slots: Map<number, TownHallSlots>) {
		const { townHall } = candidate;

		const couldPlaceAt = (thSlots: TownHallSlots) => {
			const { quota, players } = thSlots;
			if (this.belowFloor(candidate, thSlots)) {
				return false;
			}
			return players.length < quota || (players[0] !== undefined && this.outranks(candidate, players[0]));
		};

		if (townHall !== null) {
			const known = slots.get(townHall);
			return known !== undefined && known.quota > 0 && couldPlaceAt(known);
		}

		return slots.values().some((slot) => slot.quota > 0 && couldPlaceAt(slot));
	}

	/**
	 * How empty a town hall is.
	 *
	 * @returns range from 0 (full, or not tracked) to 1 (empty).
	 */
	private need(slots: Map<number, TownHallSlots>, townHall: number | null) {
		const slot = townHall === null ? undefined : slots.get(townHall);
		if (!slot || slot.quota === 0) {
			return 0;
		}
		return Math.max(0, slot.quota - slot.players.length) / slot.quota;
	}

	private reject(tag: string) {
		this.rejected.set(tag, Date.now() + REJECTED_PLAYER_TTL);
	}

	/**
	 * Whether a player should replace a tracked one, i.e. they're in a higher tier.
	 *
	 * Unknown tiers don't outrank anyone.
	 */
	private outranks(player: { tier: number | null }, other: TrackedPlayer) {
		return player.tier !== null && player.tier > other.tier;
	}

	/**
	 * Whether a player is below a town hall's tier floor (see {@link TownHallSlots.minTier}).
	 *
	 * Unknown tiers aren't, as their profile will tell.
	 */
	private belowFloor(player: { tier: number | null }, slots: TownHallSlots) {
		return slots.minTier !== null && player.tier !== null && player.tier < slots.minTier;
	}

	public static isTrackable(player: Pick<Player, 'trophies'>) {
		// For some reason, very rarely, the API will return negative trophies for a player.
		// Whatever the cause (e.g. bug or an account being penalised), better to just skip the player.
		return player.trophies >= 0;
	}
}

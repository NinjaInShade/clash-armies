import { sql } from 'kysely';
import type { MigrationFn } from '#server/migration/migrator.ts';

// oxfmt-ignore
export default function migration(runStep: MigrationFn) {
    // Live meta migrations
    // 1) The tracked player list (being in this table means being tracked)
    runStep(79, `
        CREATE TABLE api_players (
            tag VARCHAR(12) NOT NULL PRIMARY KEY,
            -- Current town hall, from their profile (NULL until it's first fetched)
            townHall TINYINT UNSIGNED NULL,
            -- When their town hall last changed (i.e. they upgraded) - NULL if it hasn't changed since being tracked
            -- Battles before it aren't stored, as they may have been at their previous town hall, which can skew results
            townHallChangedAt TIMESTAMP NULL,
            -- Current league tier (e.g. 36=Legend I, 33=Electro, etc...)
            leagueTier TINYINT UNSIGNED NULL,
            -- When the league week their tier applies to started (tiers only change between weeks)
            -- NULL when they're not in a "league group" (e.g. Legend I), so ranked battles get no tier
            leagueWeekStart TIMESTAMP NULL,
            -- Current trophies, from their profile (NULL until it's first fetched)
            -- Used to prefer the top players of a tier
            trophies SMALLINT UNSIGNED NULL,
            -- Last time we fetched their profile
            profileFetchedAt TIMESTAMP NULL,
            -- Last time we polled their battle log
            lastPolledAt TIMESTAMP NULL,
            addedTime TIMESTAMP NOT NULL DEFAULT NOW()
        )
    `);
    // 2) API army archetypes - an archetype is effectively a "grouping" of many armies - feeds into listings
    runStep(80, `
        CREATE TABLE api_archetypes (
            -- Stable reference a real army row can refer to
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            -- The identity itself, based on some core units - see signature() for more detail
            signature VARCHAR(100) NOT NULL,
            -- Which town hall this archetype applies for
            -- Can be derived from signature, but it's pretty unreadable and not worth the space savings
            townHall TINYINT UNSIGNED NOT NULL,
            -- Admin name override - by default, the name is computed based on the signature
            customName VARCHAR(100) NULL,
            -- Listing lifecycle, used for determining what armies to eventually list
            status ENUM('candidate', 'listed', 'retired') NOT NULL DEFAULT 'candidate',
            statusChangedAt TIMESTAMP NOT NULL DEFAULT NOW(),
            -- First time it was listed, so a returning army can show "back in the meta"
            firstListedAt TIMESTAMP NULL,
            -- Last listing run where it ranked within configured parameters, which drives retirement
            lastRankedAt TIMESTAMP NULL,
            -- The actual row in the armies table that the UI will show
            -- Created on first listing, and should not generally change after
            armyId INT NULL,
            CONSTRAINT fk_api_archetypes_army_id FOREIGN KEY (armyId) REFERENCES armies (id) ON DELETE SET NULL,
            CONSTRAINT unique_api_archetypes_signature UNIQUE (signature),
            INDEX idx_api_archetypes_town_hall_status (townHall, status)
        )
    `);
    // 3) Raw ranked battles, one row per ranked battle, partitioned by month on `battleAt` (NOTE: this means no foreign keys) and compressed:
    // - Partitioning helps with keeping historical queries fast
    // - Compressing helps with managing disk space
    runStep(81, `
        CREATE TABLE api_battles (
            attackerTag VARCHAR(12) NOT NULL,
            -- When the battle happened
            -- NOTE: attack logs report when attack ended, defence logs report when attack started
            battleAt TIMESTAMP NOT NULL,
            defenderTag VARCHAR(12) NOT NULL,
            -- The army itself, stored as a share code for efficiency
            shareCode VARCHAR(512) NOT NULL,
            -- This armies archetype
            -- NULL means the army had unknown IDs (e.g. new troop after a game update) and needs to be re-parsed at a later time
            -- This should only change on a signature change, or the re-parse mentioned above
            archetypeId INT NULL,
            -- Housing space of the army camp troops deployed, from the share code (NULL when archetypeId is, as it's re-parsed with it)
            -- Lets queries tell battles that deployed nearly every troop without parsing share codes - see hasNearFullTroops()
            -- NOTE: depends on game data, so like archetypeId, it needs recomputing when a troop's housing space changes
            troopHousing SMALLINT UNSIGNED NULL,
            -- Attacker's town hall (at the time of the battle)
            attackerTh TINYINT UNSIGNED NOT NULL,
            -- Defender's town hall (at the time of the battle)
            -- Lets us factor in "attacking down" as it skews army effectiveness
            defenderTh TINYINT UNSIGNED NOT NULL,
            -- Attacker's league tier (at the time of the battle)
            -- NULL for battles seen from the defending side (the attacker's tier isn't known at that time)
            leagueTier TINYINT UNSIGNED NULL,
            -- Attacker's trophies, from their profile when the battle was stored
            -- A possible skill signal within a tier - NULL when the attacker isn't tracked
            attackerTrophies SMALLINT UNSIGNED NULL,
            -- Type of battle (1=ranked, 2=legend), as the API reports it
            -- This seems derivable - "legend" battles are those in Legend I (tier 36), every lower tier's are "ranked"
            -- Kept anyway since the API distinguishes them, in case that turns out to matter (e.g. a future game change)
            battleType TINYINT UNSIGNED NOT NULL,
            stars TINYINT UNSIGNED NOT NULL,
            destruction TINYINT UNSIGNED NOT NULL,
            durationSec SMALLINT UNSIGNED NOT NULL,
            PRIMARY KEY (attackerTag, battleAt),
            INDEX idx_api_battles_archetype_time (archetypeId, battleAt)
        ) PAGE_COMPRESSED = 1
        -- Monthly partitions are created on startup - see maintainBattlePartitions() for more detail
        PARTITION BY RANGE (UNIX_TIMESTAMP(battleAt)) (
            PARTITION pmax VALUES LESS THAN (MAXVALUE)
        )
    `);
    // 4) Finished `api_battles` partitions that have been rebuilt - see `rebuildFinishedBattlePartition` for more detail
    runStep(82, `
        CREATE TABLE api_battle_partition_rebuilds (
            -- Partition name (e.g. p2026_10)
            name VARCHAR(64) NOT NULL PRIMARY KEY,
            rebuiltTime TIMESTAMP NOT NULL DEFAULT NOW()
        )
    `);
    // 5) Prepare `armies` for system generated armies derived from ranked API battles
    runStep(83, `
        ALTER TABLE armies
            -- Who made the army: 'user' (community armies) or 'api' (system generated armies made from ranked API battles)
            -- Community listings only ever show 'user' armies, live meta listings only ever show 'api' armies
            ADD COLUMN source ENUM('user', 'api') NOT NULL DEFAULT 'user' AFTER id,
            -- The army's identity - see signature() for more detail
            -- Will allow us to match community armies to API ones, which could be useful
            -- Filled on save, and backfilled on startup for existing, which also recomputes it when the signature version changes
            ADD COLUMN signature VARCHAR(100) NULL AFTER townHall,
            ADD INDEX idx_armies_signature (signature)
    `);
    // 6) The system user, which owns live meta armies - see `SYSTEM_USER` in `UserAPI.ts` for more detail
    runStep(84, `
        INSERT INTO users (googleId, username) VALUES ('system:api', 'system:api-battles')
    `);
    // 7) The latest scores for an archetype, replaced by every listing run
    // Only archetypes with pro battles in the time window have a row, so this should stay relatively small
    runStep(85, `
        CREATE TABLE api_archetype_scores (
            archetypeId INT NOT NULL PRIMARY KEY,
            townHall TINYINT UNSIGNED NOT NULL,
            -- 1 is the best of its town hall, NULL when ineligible
            \`rank\` SMALLINT UNSIGNED NULL,
            -- Wilson lower bound of its 3-star rate - see scoreArchetypes() for more detail
            score DOUBLE NOT NULL,
            battles INT UNSIGNED NOT NULL,
            threeStars INT UNSIGNED NOT NULL,
            -- Those against its own town hall (the rest are against higher ones)
            sameThBattles INT UNSIGNED NOT NULL,
            sameThThreeStars INT UNSIGNED NOT NULL,
            players INT UNSIGNED NOT NULL,
            avgDestruction FLOAT NOT NULL,
            avgDurationSec FLOAT NOT NULL,
            scoredAt TIMESTAMP NOT NULL,
            INDEX idx_api_archetype_scores_town_hall_rank (townHall, \`rank\`),
            CONSTRAINT fk_api_archetype_scores_archetype_id FOREIGN KEY (archetypeId) REFERENCES api_archetypes (id) ON DELETE CASCADE
        )
    `);
    // 8) App settings (changed from the admin panel)
    runStep(86, `
        CREATE TABLE settings (
            name VARCHAR(50) NOT NULL PRIMARY KEY,
            value JSON NOT NULL,
            updatedBy INT NULL,
            updatedTime TIMESTAMP NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_settings_updated_by FOREIGN KEY (updatedBy) REFERENCES users (id) ON DELETE SET NULL
        )
    `);
    runStep(87, async (db) => {
        // Move metric weights into the new settings table
        await sql`
            INSERT IGNORE INTO settings (name, value)
            SELECT
                'metricWeights',
                JSON_OBJECTAGG(
                    CASE name
                        WHEN 'page-view' THEN 'pageView'
                        WHEN 'copy-link-click' THEN 'copyLinkClick'
                        WHEN 'open-link-click' THEN 'openLinkClick'
                        ELSE name
                    END,
                    weight
                )
            FROM metrics
            WHERE name IN ('vote', 'page-view', 'copy-link-click', 'open-link-click')
                AND (name, weight) NOT IN (('vote', 50), ('page-view', 1), ('copy-link-click', 5), ('open-link-click', 5)) -- Current defaults
            HAVING COUNT(*) > 0
        `.execute(db);
        await sql`ALTER TABLE army_metrics DROP FOREIGN KEY IF EXISTS fk_army_metrics_metric_name`.execute(db);
        await sql`ALTER TABLE army_metrics DROP INDEX IF EXISTS fk_army_metrics_metric_name`.execute(db);
        await sql`DROP TABLE IF EXISTS metrics`.execute(db);
    });
    // Automatic YouTube army guides
    // 9) Creators whose uploads are scanned for army links (being in this table means being scanned)
    runStep(88, `
        CREATE TABLE youtube_channels (
            -- Channel ID
            id VARCHAR(24) NOT NULL PRIMARY KEY,
            -- Without the @ (NULL if the channel has none)
            handle VARCHAR(100) NULL,
            title VARCHAR(100) NOT NULL,
            thumbnailUrl VARCHAR(255) NULL,
            -- Every channel has a playlist of its uploads, which is how videos are listed
            uploadsPlaylistId VARCHAR(34) NOT NULL,
            -- Last time its details (title etc...) were fetched
            fetchedAt TIMESTAMP NULL,
            -- Last time its uploads were listed
            lastScannedAt TIMESTAMP NULL,
            -- NULL for seeded channels, or if their account is gone
            addedBy INT NULL,
            addedTime TIMESTAMP NOT NULL DEFAULT NOW(),
            CONSTRAINT fk_youtube_channels_added_by FOREIGN KEY (addedBy) REFERENCES users (id) ON DELETE SET NULL
        )
    `);
    // 10) Uploads of those channels within the time window, with or without army links (so each is only fetched once)
    runStep(89, `
        CREATE TABLE youtube_videos (
            id VARCHAR(11) NOT NULL PRIMARY KEY,
            channelId VARCHAR(24) NOT NULL,
            title VARCHAR(150) NOT NULL,
            publishedAt TIMESTAMP NOT NULL,
            durationSec MEDIUMINT UNSIGNED NOT NULL,
            viewCount INT UNSIGNED NOT NULL,
            -- Last time its details were fetched (YouTube's policies require refreshing stored data at least every 30 days)
            fetchedAt TIMESTAMP NOT NULL,
            CONSTRAINT fk_youtube_videos_channel_id FOREIGN KEY (channelId) REFERENCES youtube_channels (id) ON DELETE CASCADE
        )
    `);
    // 11) Army links found in a video's description, one row per distinct army
    runStep(90, `
        CREATE TABLE youtube_video_armies (
            id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
            videoId VARCHAR(11) NOT NULL,
            -- Order in the description, from 0
            position TINYINT UNSIGNED NOT NULL,
            -- NOTE: share codes don't include the town hall, so it's worked out from the title
            -- and army every time they're matched, as it depends on game data, which can change
            shareCode VARCHAR(512) NOT NULL,
            CONSTRAINT unique_youtube_video_armies_video_share_code UNIQUE (videoId, shareCode),
            CONSTRAINT fk_youtube_video_armies_video_id FOREIGN KEY (videoId) REFERENCES youtube_videos (id) ON DELETE CASCADE
        )
    `);
    // 12) Which armies (API and community) each video army matches, and how closely
    runStep(91, `
        CREATE TABLE youtube_army_matches (
            videoArmyId INT NOT NULL,
            armyId INT NOT NULL,
            -- 0 to 1
            similarity FLOAT NOT NULL,
            -- Hidden by an admin (e.g. a wrong match)
            hidden BOOLEAN NOT NULL DEFAULT FALSE,
            PRIMARY KEY (videoArmyId, armyId),
            CONSTRAINT fk_youtube_army_matches_video_army_id FOREIGN KEY (videoArmyId) REFERENCES youtube_video_armies (id) ON DELETE CASCADE,
            CONSTRAINT fk_youtube_army_matches_army_id FOREIGN KEY (armyId) REFERENCES armies (id) ON DELETE CASCADE
        )
    `);
    // 13) Seed creators (more can be added from the admin panel later)
    runStep(92, async (db) => {
        const channels = [
            { idWithoutPrefix: 'Fn8X8ddUJxFbzdywMmK6IQ', handle: 'SirMooseGaming', title: 'Sir Moose Gaming' },
            { idWithoutPrefix: 'QJJGSWnPUCb8uKV_MoJeOA', handle: 'BlueprintCoC', title: 'Blueprint CoC' },
            { idWithoutPrefix: 'XqIe8YrT3zw8f3W73Q7qhg', handle: 'CorruptYT', title: 'CorruptYT' },
            { idWithoutPrefix: 'LKKvlo0yK8OgWvjCiZQ3sA', handle: 'itzueng-clashofclans', title: 'iTzu [ENG] - Clash of Clans' },
            { idWithoutPrefix: 'g1dn1GQJpXhmrJI_Z6FURg', handle: 'Sturge', title: 'Sturge' },
            { idWithoutPrefix: '85aYbNSFjsJdxfpxgQr8tA', handle: 'JudoSloth', title: 'Judo Sloth Gaming' },
            { idWithoutPrefix: 'JBboGVe7LDwNuQ02L4zmbQ', handle: 'ClashBashing', title: 'Clash Bashing' },
            { idWithoutPrefix: 'j36AB2gZB0T-3flRor6elw', handle: 'aky16gaming', title: 'Aky16 Gaming' },
            { idWithoutPrefix: 'OigsbKiByxFZMpzQ-BdYqQ', handle: 'hookedtoclash', title: 'HookedToClash' },
            { idWithoutPrefix: 'XAu08SgEedCcZHXdZpbV-A', handle: 'mcduffygaming1110', title: 'MCDUFFY GAMING' },
            { idWithoutPrefix: 'WcAaw5gtYYfaEe2_ctB6wg', handle: 'opi333coc', title: 'Opi' },
            { idWithoutPrefix: 'Fi3w8g5RTXtfhvR1TNrGaw', handle: 'aceclashofclans', title: 'Ace' },
            { idWithoutPrefix: 'k5n4jxXY7girY-jYDBSLrQ', handle: 'apkseriespro', title: 'Apk Series Pro' },
            { idWithoutPrefix: 'hsLWX9WH_soMte5iMUJIDw', handle: 'marinaulenglish', title: 'marinaul (english)' },
            { idWithoutPrefix: 'wMPczpFS_-KUA9GkrqsNPA', handle: 'habibi.9999', title: 'Clash With HABIBI' },
            { idWithoutPrefix: 'UuS5x_yHmfXpXZSWtb0_dw', handle: 'clashsilu', title: 'CLASH SILU' },
            { idWithoutPrefix: 'LFv2fNT-P3KA5FVpdBhaEQ', handle: 'clashwithakash8443', title: 'Clash With Akash' },
            { idWithoutPrefix: 'TZkh6z-fGpNuFCSgZ2rEYQ', handle: 'proclashers007', title: 'Pro Clashers' },
            { idWithoutPrefix: 'ZNH1Dk8RdQYwj7ELiPUzxA', handle: 'thestealthyt', title: 'The Stealth' },
            { idWithoutPrefix: 'pdilnwgc6uiQWb1LjEsTnw', handle: 'revivegamingcoc', title: 'Revive Gaming - Clash of Clans' },
            { idWithoutPrefix: 'qbtonUfSbmj3z6EtlQkFQw', handle: 'angrygoblinyt', title: 'AngryGoblin' },
        ];
        await db
            .insertInto('youtube_channels')
            .values(channels.map((channel) => {
                return {
                    id: `UC${channel.idWithoutPrefix}`,
                    handle: channel.handle,
                    title: channel.title,
                    uploadsPlaylistId: `UU${channel.idWithoutPrefix}`,
                }
            }))
            .execute();
    });
    // Equipment rarity replaces the epic flag, now that there's more than two tiers (legendary).
    // Set by the game data sync - backfilled here so the data is correct before the sync runs.
    runStep(93, `
        ALTER TABLE equipment
        ADD COLUMN rarity ENUM('common', 'epic', 'legendary') NOT NULL DEFAULT 'common' AFTER name
    `);
    runStep(94, `
        UPDATE equipment SET rarity = 'epic' WHERE epic = 1
    `);
    runStep(95, `
        ALTER TABLE equipment
        DROP COLUMN epic
    `);
}

# Live Meta

This is a technical overview for the live meta functionality. Effectively, this document covers:

- which players we follow
- how their battles are collected and stored
- how battles are grouped into armies
- how the above armies are scored, ranked and listed

NOTE: the code holds the most detail, this is really just a high-level picture with select important details.

## Overview diagram

![Clash Armies live meta architecture](./live-meta.excalidraw.png)

## 1. The Clash of Clans API

`ClashAPI` is the entrypoint for all things related to querying the Clash of Clans API, and is what makes this feature possible.

It wraps the official API (`https://developer.clashofclans.com`). NOTE: without the `COC_API_TOKEN` token set, neither collection or the listing job runs.

- Rate limits aren't documented, but we stay well under what seems safe
  - At most 20 requests a second, 2 at a time.
  - A 429 pauses every request, not just the one that failed
- Retries only happen for failures that are likely to go away (e.g. a 429, a timeout)
  - Failures like maintenance or cases like "this player doesn't exist" are their own errors, which the collector handles
- Responses are validated/normalised
- Requests can be paused from the admin panel (discovery and polling then wait until resumed)

<!-- TODO ### What a battle log gives us, and what it doesn't

A player's battle log holds their **last 16 attacks**, plus defences, each with the attacking army as a **share code**: the same string as an in-game army link.

**A share code lists what was deployed, not what was brought.** A quick 3-star that leaves troops or spells in camp looks like a smaller army. A failed attack might only show a few troops. Many rules below exist to cope with that. -->

## 2. Choosing who to follow (`PlayerDiscovery`)

The API doesn't provide an endpoint to just "get battles". We have to first find players and then query their battle logs. This is that first step.

Each town hall has a quota (`townHallQuotas`) that regulates how many players we should aim to track. Some details:

- No quotas for town hall's below TH7 since the API gives us nothing lower than this (TH7 is when ranked mode unlocks)
- A new town hall takes the newest quota until it's given its own
- The quotas aim for a similar number of counted battles per town hall (see [which battles count](#6-which-battles-count)), so players per town hall differ a lot:
  - The newest town hall (mostly Legend League) attacks the most, so it has the lowest quota to not over-collect battles
  - Lower town halls attack far less, so they need more players to get the same number of battles
  - The lowest town halls have fewer players in ranked, so their quotas are what can be filled rather than what would even them out
  - NOTE: collecting more is not necessarily better, at some point it's a waste of storage space

Discovery runs every 6 hours, or straight away from the admin panel (e.g. after raising a quota). Each run:

1. Untracks players who are not useful anymore (e.g. haven't attacked for many days)
2. Finds candidate players (e.g. attackers seen in tracked players' defence logs, members of their league groups and clans, location rankings, etc...)
3. Checks candidates' profiles (emptiest town halls first) to decide what to do with each candidate
   - If their town hall has room, they become tracked
   - If the town hall hasn't got room, they may _replace_ that town hall's lowest player (e.g. if they're in a higher league tier)
   - Replacing rather than using a minimum tier keeps each town hall at its own top tiers, without knowing tier floors in advance
   - Players below their town hall's [tier floor](#6-which-battles-count) are never tracked, as none of their battles would count

Lower town halls are reached mostly through clans, as rankings are almost all the newest town hall(s).

If a player is in the `api_battles` table, that means they are being followed.

`PlayerDiscovery` simply provides the API to perform a run, but does not start them itself (that happens in the next step).

## 3. Collecting battles (`BattleCollector`)

The battle collector initialises a single background loop that alternates between discovery (when due, using the API from `PlayerDiscovery`) and polling due players for their battle logs (i.e. their attacks).

This loop is restart-safe (when players are due lives in the database). It also has bounds and slowdown systems in-place (e.g. backing off when the server is busy).

Overview of player polling rules:

- Players who attacked in the last day are polled every 6 hours, everyone else daily
- Players never polled go first
- A player's profile (town hall, league tier, trophies, etc...) is refreshed daily, and whenever their league week has ended

### Battle log processing (`toBattles`)

Before storing the battle log's battles, we filter and process it. For example:

- We drop battles where nothing was deployed
- We drop battles that contain unexpected values to be safe/robust (e.g. share codes that are too long)
- We normalise attacker/defender fields depending on what side the log came from
- We analyse the share codes and generate signatures (see [identity signatures and archetypes](#5-identity-signatures-and-archetypes))

If a battle has has IDs the game data doesn't know (e.g. a new troop after a game update), the battle is stored without a signature, and the unknown IDs are reported in the admin panel. After the game data is updated, the next startup re-parses them.

### Storing (`storeBattles`)

Once we have processed the log, we store this data in `api_battles`. New archetypes are created for new signatures (as `candidate`s), then the battles are inserted.

A quirk of the Clash of Clans API to know about is that a battle between two tracked players is in both logs, but the attacker's log times it around when it ended, and the defender's around when it started. For this reason, we have to de-duplicate ourselves manually, as opposed to an upsert or similar on the (`attackerTag`, `battleAt`) primary key.

## 4. Storage overview

| Table                       | What it holds                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `api_players`               | Tracked players - town hall, tier, trophies, when polled / profile fetched, etc...                                                                      |
| `api_battles`               | One row per battle - share code, archetype, attacker/defender town halls, attacker tier and trophies, stars, destruction, duration, etc...              |
| `api_archetypes`            | One row per signature - town hall, listing status, custom name, the `armies` row shown for it, etc...                                                   |
| `api_archetype_scores`      | The latest listing run's scores and ranks (replaced every run)                                                                                          |
| `armies` (`source = 'api'`) | The army shown for a listed archetype (owned by the system user)                                                                                        |
| `youtube_*`                 | YouTube guides - creators, their videos, the army links in them, and which armies those match (see [YouTube guides](#13-youtube-guides-videoguidesapi)) |

`api_battles` is the big one (hundreds of thousands of rows a month)

- It's partitioned by month on `battleAt` for efficient querying
  - This is the reason this table has no foreign keys (MariaDB disallows them when partitioned)
  - On startup and hourly, partitions are maintained and created up to 2 months ahead (MariaDB doesn't automatically do this for you)
- It's page compressed for efficient historical storage.
  - Around the start of each month, the oldest finished month (i.e. month just gone) is rebuilt, packing it, which roughly halves it on disk (rows arrive out of key order, leaving pages part full)
- Generally, we store the raw information, e.g. the share code, rather than units, as its more efficient and can be derived later
  - There are exceptions to this (e.g. `troopHousing`) which are used in instances where just re-computing later is more expensive for the runtime, than just storing it

## 5. Identity: signatures and archetypes

These two concepts are the way we store and process many thousand armies, but then present one army to the end-user.

The signature is effectively a "grouping" of many armies down to a core identity. An archetype is every battle with the same signature.

The exact rules on how a signature is established can be found in the `signature` function in the code, but generally speaking it's largely shaped around the "core" troops of the army (i.e. units taking up the most troop capacity).

### Changing the signature

`api_battles.archetypeId` is written when a battle is stored and is effectively a cache of its signature. Changing the signature rules needs a `SIGNATURE_VERSION` bump and regrouping every battle into new archetypes. NOTE: this is not yet implemented, but will be necessary when if we need to do a bump in the future.

## 6. Which battles count

Everything from here on reads `countedBattles`. These are the time window's "pro" battles, capped per player:

- Time window: the last 30 days (subject to change, but really should fit within the `api_battles` partitioning window)
- Not hitting down: the defender's town hall is at least the attacker's.
  - So counted battles are against the army's own town hall _and_ against higher ones, and every total includes both (e.g. `battles`, `threeStars`, the 3-star rate shown, the score)
  - Scores also store the part against its own town hall (`sameThBattles`, `sameThThreeStars`), which nothing uses yet
- Tier floors (`proTierFloors`): e.g. at TH19 we only count battles at Legend I (rank 36), to only count high-quality battles
  - Not all town hall's have floors, particularly the lower town halls where it's not as important
- At most 10 battles per player per archetype (their most recent), so a few "specialists" playing an army a lot don't decide its rate.

## 7. Scoring and ranking (`archetypeScoring.ts`)

<!-- TODO -->

The listing job totals every archetype's counted battles, then `scoreArchetypes` scores and ranks each town hall's archetypes.

Eligible archetypes have at least:

- 30 distinct players
- 20 battles deploying nearly every troop (at least 90% of the town hall's troop capacity, `hasNearFullTroops`).
  - Without this, battles where a core troop was left in camp (mostly quick wins) form their own archetypes with very high 3-star rates
  - It also removes archetypes made of failed attacks (empty or Healer-only cores)
  - Near-full counts come from each battle's stored troop housing against its town hall's capacity, so they don't need share codes parsing, which is more efficient

An archetype's score is the Wilson 95% lower bound of the average player's 3-star rate, with _n_ = players. It's over players rather than battles, as a player's battles reflect their skill and aren't independent - over battles, armies played by a few strong players can appear certain. Being a lower bound, a high rate from few players doesn't beat a slightly lower one from many.

Ties break on average destruction, then battles.

Important notes:

- Usage isn't part of the score - the list answers "what performs best", not "what's most used"
  - Usage is shown on cards instead (battles and players)
- Ineligible archetypes still get a score and a row, but no rank

## 8. The listing job (`LiveMetaAPI.runListing`)

Runs hourly (and on startup). Each run:

1. Scores every archetype with counted battles (see above), and replaces `api_archetype_scores`
2. Marks archetypes ranked within `keepRank` (20% over `maxListSize`) as just ranked (`lastRankedAt`)
3. Per town hall (newest first):
   - Lists archetypes ranked within `maxListSize` that aren't listed yet
     - Listing creates the archetype's `armies` row from its recommended army (below)
     - An archetype without a valid recommended army is skipped, leaving a gap in the ranks
   - Retires listed archetypes that haven't ranked within `keepRank` for `retireDays`
     - The margin between `maxListSize` and `keepRank` stops armies around the last rank from being retired and listed again every few days
   - Retires straight away listed archetypes with enough players to rank, but too few near-full battles
     - These aren't armies that dropped down the ranks, but ones that were never really armies
4. In one pass over every listed archetype's battles (`updateListedArmies`, one query, each share code parsed once):
   - Computes every listed army's page stats (see [what the site shows](#11-what-the-site-shows)), replacing the last run's
   - Additionally, once a day, refreshes its troops (and generated name) from its _current_ recommended army
5. Refreshes the cached summary (town halls with listings, which unit pages have armies, battles this week, etc...)

NOTE: retiring keeps the `armies` row, so an archetype ranking again is listed with the same page, votes and comments (and the page can say "back in the meta"). It does not delete the `armies` row.

There is an outage guard to be aware of - a town hall whose tracked players haven't been polled for a day looks like a collection outage (e.g. the collector stopped), so nothing there is listed or retired, rather than slowly retiring everything.

### Statuses

The status of an archetype goes `candidate` -> `listed` -> `retired` (and then _could_ go back to `listed`)

Archetypes that never rank within `maxListSize` stay candidates (with no `armies` row).

## 9. The recommended army and choices (`armyChoices.ts`)

An archetype is essentially many slightly different armies. Its army page shows choices - what players pick within it, with how often each option is used and how it performs.

As mentioned before, the identity of a signature is roughly the "core" troops, and we do that to not fragment many armies into loads of smaller, similar armies. However, the other choices of an army are equally as important (e.g. support troops, hero pets/equipment, etc...), so this fills that gap and is a level down from the signature.

Because quick wins show what was deployed, but not brought, some choices are only judged on battles that show everything for that choice, for example:

- Support troops on battles that deployed every troop
- Hero set on battles that deployed as many heroes as the town hall allows (its `heroSlots`)
- Spell set and clan castle spells on battles that cast every spell

In some cases, choices are left out altogether, for example:

- Pets at town halls without a pet house, where every hero's would only be "None"
- A hero's equipment/pet on an army's page, when the hero is in under 1% of its battles
  - A few players swapping a hero in would otherwise give it choices, while the hero sets (which hide options under 1%) don't show it

### Picking an option (`pickOption`)

Determines the most used option, unless a common alternative has a player Wilson lower bound above the most used option's average player rate. Most differences between options are small, noisy, and only associations (better players may favour an option), so what most players use is the safe default.

The bound is over players rather than battles, as with ranking.

### The recommended army (`recommendBattles`)

The actual army shown on the archetype's army page, and eventually copied into the game. It's the battle matching the most main picks (support troops, hero set, spell set, siege machine), then the most picks overall, then closest to the average army, then the newest. Candidates are:

- Complete battles (every hero, troop, spell, and clan castle troop and spell deployed), if there are at least 20
- Otherwise, battles deploying nearly every troop (every ranked archetype already has at least 20, from the near-full gate).

Never just _any_ battle - e.g. a quick win leaving most of the army out would be recommended otherwise, which may not be effective.

NOTE: choices are independent, so the best matching battle can still differ from some picks (e.g. a different spell set). The choice tables show picks either way, and marks the option the shown army uses where it isn't the pick.

## 10. Names

An API army's default name (`apiArmyName`) is every core troop, then "with" its support troops while fewer than 3 troops are named, most housing first, for example:

- "Thrower with Ruin Witch + Healer"
- "Thrower + Ruin Witch with Healer"

As an archetype is its set of core troops, two armies of a town hall never share a name. Admins can also set a custom name instead (which is kept on the archetype).

## 11. What the site shows

- Listings (`getListing`): listed archetypes ranked within `maxListSize`, per town hall in rank order, or across town halls by score (e.g. unit pages, `/meta/troops/*`).
  - `maxListSize` defaults to a page of an army list (`ARMIES_PAGE_SIZE`, 20), so a town hall's page has no pagination, while lists across town halls (unit pages) do
    - At 20, five town halls list fewer armies than are eligible (TH18 31, TH13 29, TH14 25, TH12 24, TH11 21), and their top 20 still hold 89-94% of their counted battles
  - A banner under the last army (of the last page) says there are no more, as only armies enough top players win with are listed
  - Cards show useful information like the rank, 3-star rate, average destruction and battles
  - NOTE: cards show the plain 3-star rate (`threeStars / battles`) while ranks use the player Wilson score, so sorting by the visible rate won't give the rank order
  - NOTE: filters match an API army's stored troops, i.e. its recommended army, as that's what's shown
- Army pages for API armies show stats (e.g. totals and usage over time) and the choices with their picks
  - Usage over time (also on the home page's town hall cards) is the army's share of its town hall's battles, each day's over the week up to it (`rollingShare`)
    - Not battles per day, which follow how many battles were collected that day
    - Over every battle that would count before `maxBattlesPerPlayer`, so it's close to, but not the same as, the "Usage" stat (which is over counted battles)
    - It starts at the first day its town hall has 500 battles over that week, as a share of very few battles says nothing (e.g. while collection is starting for a town hall). The smallest town hall collects about ~1,500 a week
  - Computing stats parses every battle's share code (over potentially many battles), so listed armies' are computed by the listing job
  - Others' (e.g. retired) are computed when viewed, cached for up to an hour or until the next run
  - Retired armies keep their page, but show a "left the live meta" note
  - NOTE: API armies can't be edited or deleted by anyone (only renamed, through the archetype's custom name), as they are a system army

NOTE: community listings only ever show `user` armies, and live meta listings only `api` ones.

## 12. Admin panel

The admin panel has useful information and controls related to live meta for monitoring, tweaking and regulation. For example:

- Clash API tab:
  - Pause/resume all requests
  - Run discovery now
  - Various collector config options (some configurable)
  - Stats (e.g. request counts/failures, polling backlog, etc...)
  - Battles per town hall (in the last 7 days) to judge quotas
  - `api_battles` partitions
  - Other diagnostics...
- Live meta tab:
  - Run listing job now
  - Various live meta config options (some configurable)
  - Per town hall diagnostics (% hitting down, etc...)

Any configs that can be changed at runtime are persisted in the `settings` table, so therefore will apply even after a restart.

Any relevant config changes wait for any listing run to finish first, so a run never uses part old and part new config.

## 13. YouTube guides (`VideoGuidesAPI`)

Army links in creators' YouTube videos are matched to armies (API _and_ community), so army pages can show videos of an army like theirs.

NOTE: without `YOUTUBE_API_KEY` set, nothing is scanned (and channels can't be added).

- Creators are in `youtube_channels` (a few seeded off the bat, then managed from an admin page)
- `YouTubeAPI` wraps the YouTube Data API v3
  - The default quota is 10,000 units a day, a run normally uses well under 100, and requests stop at a 9,000 budget
- Runs hourly, after the listing job (as it can create and refresh API armies to match):
  1. Lists each channel's new uploads within a certain window (to keep guides up-to-date and relevant), storing every video and the army links in its description
  2. Refreshes stored videos (YouTube's policies require refreshing stored data within 30 days), more often while new (creators often add/fix links after uploading), deleting those gone from YouTube or out of the window
  3. Works out every video army's town hall(s) again, then matches it to every army with the same signature at any of them, with a similarity score, replacing the last run's matches

### Town halls

Share codes don't include the town hall, so it's worked out (`analyseVideoArmy`) from:

- the town hall(s) the title names (e.g. "TH17", "Town Hall 19s")
- the town halls the army is valid at (unlocks, capacities), and of those, which it nearly fills every troop of (guides typically link whole armies)

Consecutive town halls' troop capacities are typically very close to each other, so a full army also looks "nearly full" a town hall or two above. Without a title to go on, it's the _lowest_ it nearly fills, plus any above with the _same_ troop capacity (e.g. TH18 and TH19), which it fills just as well, so it's matched at each. Failing that, the lowest it's valid at.

### Similarity (`armySimilarity`)

Matching is already gated on the signature (town hall + core troops), so the score is about the rest of the army - each part (support troops, spells, equipment, pets, siege, clan castle) by how much of the bigger of the two they share, weighted towards support troops and spells (what players vary most within the same army), then equipment.

- Support troops (every troop but the core ones), spells and the clan castle are compared by housing space, support troops out of at least 10% of the troop capacity (so one extra troop isn't the whole part being different)
- Heroes aren't compared, as nearly every army brings every hero (and the equipment shows which anyway), and pets are compared by the hero they go with
- Optional parts only one army has are left out, as community armies often leave them out (e.g. no clan castle)
- Sieges match if the two share one, as share codes can list several but armies on the site keep one
- Only matches of at least `MIN_SIMILARITY` are shown

## Final takeaways

- Deployed, not brought: any new rule judging armies by their share code has to consider quick wins (things left out) and failed attacks (little deployed)
  - Generally, judge on complete or near-full battles where it matters
- Players, not battles: rates are over players wherever something is ranked or picked
- Game data matters: housing spaces and capacities feed signatures, and hero slots and capacities feed completeness
  - A game update changing them can move battles between archetypes (so requires a signature version bump) or change which battles count as complete
- Everything after storage is derived: scores, ranks, choices and recommended armies are recomputed hourly from `api_battles`, so changes to those rules apply on the _next_ run

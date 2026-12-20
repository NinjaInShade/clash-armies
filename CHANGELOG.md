## [0.14.4] - 2026-12-20

- Improve transactions in migrations
- Add image conversion script
- Add GitHub deploy workflow
- Update Node version

## [0.14.3] - 2026-12-13

- Add OpenGraph support (social media link sharing)
- Update Node version

## [0.14.2] - 2026-12-10

- Add new legendary Blizzard Axe equipment

## [0.14.1] - 2026-12-08

- Add new blacksmith level
- Update dependencies

## [0.14.0] - 2026-12-04

- Add automatic linking of YouTube guides to armies
- Add live meta functionality
  - Collect ranked battles from the Clash of Clans API
  - Rank the best armies at every town hall hourly from collected ranked battles
  - Add army pages with battle stats, usage over time and popular choices
  - Add pages by town hall and by unit
  - Add best ranked armies from each town hall on the home page
- Overhaul home page UI
- Add site announcements

## [0.13.2] - 2026-11-16

- Add town hall 19
- Add new Squad troops
- Add new Heroic spell
- Add various new unit levels
- Update Node version

## [0.13.1] - 2026-11-01

- Improve imprecise hero slot rules
- Improve clan castle unit rules
- Fix some incorrect game data
- Fix logger.debug always logging
- Add process tab to admin page
- Update project dependencies

## [0.13.0] - 2026-10-17

- Fix account menu not closing after navigating to profile
- Format army downloads to include comma separators
- Improve army list pages performance by a factor of 4-6x
- Improve app performance via unified indexed lookup API
- Improve responsiveness of app docker startup
- Improve test suite performance
- Update project dependencies

## [0.12.6] - 2026-10-09

- Add new Portal Pendant equipment
- Add privacy policy

## [0.12.5] - 2026-09-05

- Add new Diggy levels

## [0.12.4] - 2026-08-16

- Add `/sitemap.xml` endpoint
- Optimise page bundle sizes
- Replace prettier with `oxfmt`

## [0.12.3] - 2026-08-16

- Fix optimistic vote count double counting an existing vote
- Fix clearing a vote deleting all other user's votes

## [0.12.2] - 2026-08-15

- Add new Revenge Deck equipment

## [0.12.1] - 2026-08-09

- Optimise fonts for better delivery and reduced layout shift
- Optimise home page hero images for reduced layout shift
- Enable updating army metric weights at runtime via admin panel
- Cache army metric weights on startup
- Bin barrel files
- Update various dependencies

## [0.12.0] - 2026-08-02

- Overhaul filtering UI
- Overhaul pagination UI
- Improve army list pages load times and on-page performance
- Reduce data sent over the network on army list pages
- Fix invalid canonical URL for `/armies/town-hall-{level}` page
- Update various dependencies

## [0.11.3] - 2026-07-26

- Fix bug with space to enter newline erroring in the guide editor
- Show feedback banner if user dismissed it at least two months ago

## [0.11.2] - 2026-07-18

- Improve query performance

## [0.11.1] - 2026-07-17

- Update various dependencies
- Make "Find army" home page button navigate to popular armies page
- Fix admin page queries

## [0.11.0] - 2026-07-17

- Replace historical dependencies with more robust options

## [0.10.4] - 2026-06-21

- Allow app assets to be better optimised and cached
- Fix canonical popular armies page URL

## [0.10.3] - 2026-06-17

- Add new Angry Spell spell
- Add new Ruin Witch troop
- Add new dark barrack and dark spell factory levels
- Add new BK/AQ/GW hero levels

## [0.10.2] - 2026-06-09

- Add new Monolith Arrow equipment

## [0.10.1] - 2026-06-07

- Fix google login failing in some cases

## [0.10.0] - 2026-06-07

- Add LICENSE
- Update README
- Fix links inside menu's blocking client-side rendering
- Update various dependencies
- Improve robustness of authentication (session invalidation is required)

## [0.9.2] - 2026-06-05

- Update naming of "Rising armies" to "New armies"
- Increase max armies a user can create

## [0.9.1] - 2026-06-03

- Improve query performance, speeding up army pages loading

## [0.9.0] - 2026-06-03

- Update Barbarian King to be available at Town Hall 4
- Display army downloads on army card
- Internal: move to declarative game data file

## [0.8.3] - 2026-05-02

- Switch to `pnpm` package manager

## [0.8.2] - 2026-05-02

- github actions CI test

## [0.8.1] - 2026-05-02

- Add new Sky Wagon siege machine
- Add new Electro Fangs equipment
- Add new army camp, workshop and blacksmith levels
- Add various new unit levels

## [0.8.0] - 2026-05-02

- Migrate deployment to docker
- Database connection now uses `DB_HOST`/`DB_PORT` env vars (defaults `localhost`/`3306`)

## [0.7.2] - 2026-04-26

- Fix incorrect max barracks level for town halls 16 and 17

## [0.7.1] - 2026-04-12

- Add non-intrusive feedback banner
- Add more stats to admin page

## [0.7.0] - 2026-04-12

- Add new Rocket Backpack equipment
- Add armies browser page to enable searching by unit

## [0.6.0] - 2026-03-01

- Add new Dragon Duke hero
- Add new Fire Heart equipment
- Add new Flame Blower equipment
- Add new Stun Blaster equipment
- Add new Greedy Raven pet
- Add new Stick Horse equipment
- Add various new unit levels
- Add ability to set player tag (NOTE: not yet used to show stats etc...)
- Show "Member since" text on user profile
- Merge "Latest" and "All" army pages into one "Rising" page
- Updated webmanifest to use better fitting theme colours
- Fixed valid youtube guide URLs not being accepted
- Improve comment and notification time formatting

## [0.5.10] - 2026-01-01

- Add new Frost Flake RC equipment

## [0.5.9] - 2025-11-20

- Add town hall 18
- Add new Meteor Golem troop
- Add new Totem spell
- Add various new unit levels

## [0.5.8] - 2025-11-08

- Update dependencies

## [0.5.7] - 2025-11-08

- Add new Meteor Staff MP equipment

## [0.5.6] - 2025-10-08

- Add new Heroic Torch GW equipment
- Add new unit levels

## [0.5.5] - 2025-06-21

- Calculating popular armies now takes in various metrics rather than just votes
- Allow navigating to army builder page without being logged in - but still require being logged in to access it - partly a potential SEO benefit for the time being
- Close popup menus on scroll

## [0.5.4] - 2025-06-19

- Add Ice Block spell
- Add new unit levels

## [0.5.1] - 2025-06-08

- Add Dark Crown equipment
- Optimise images
- Allow clicking on unit again to remove it in the filters popup
- Fix navigating back on user page not always working
- Fix pet replacement not updating UI

## [0.5.0] - 2025-06-08

- Add various new army-related pages (e.g. latest, popular, town hall)
- Add army tagging
- Improved desktop & mobile navigation
- Improved army card UI/UX
- Improved view army UI/UX
- Improved comment UI/UX
- Various small UI tweaks

## [0.4.0] - 2025-05-24

- Add ctrl+s shortcut to save army
- Fix link import breaking in edge case
- Fix duplicate unit/equipment/pets bug
- Fix clan castle filtering not working
- Improve army type determination
- Increase max comment length
- Increase default toast notification duration
- Auto-scroll to errors
- Internal improvements (better army metrics beta)

## [0.3.17] - 2025-05-18

- Add canonical tag for specific army pages

## [0.3.16] - 2025-05-18

- Add Super Yeti troop

## [0.3.14] - 2025-05-15

- Improve req/res/error logging

## [0.3.10] - 2025-05-15

- Add robots.txt file

## [0.3.9] - 2025-05-14

- Add misc SEO tags

## [0.3.8] - 2025-05-13

- Sort armies by most recent on the homepage

## [0.3.7] - 2025-05-13

- Fix page scrolling every time you click load more armies

## [0.3.6] - 2025-05-13

- Change default sort order on armies page to newest first

## [0.3.5] - 2025-05-13

- Fix hog rider doll equipment incorrect clash id

## [0.3.4] - 2025-05-13

- Add action figure equipment
- Fix voting on army shifting ordering live
- Show only the upvote icon if not logged-in
- Change UI separators to be circular

## [0.3.3] - 2025-05-12

- Add ads.txt file

## [0.3.2] - 2025-05-12

- Fix bugs with importing from army link

## [0.3.1] - 2025-04-20

- Fix login button not closing sidebar

## [0.3.0] - 2025-04-20

- Add import/export/copy link support for clan castle & heroes
- Add fine-grained hero selection (along with Minion Prince support)
- Add comment notifications
- Remove training time
- Remove max armies display text
- Fix scrolling position bug when navigating
- Add all new troops/spells/pets/equipment and new levels
- (internal) refactor codebase for easier expansion
- (internal) update to latest packages

## [0.2.0] - 2024-09-07

- Add guide support to armies
- Add ability to comment on armies
- Add ability to import units from clash of clans army link
- Add new "Magic Mirror" archer queen equipment
- Improve and extend filtering UI/capabilities

## [0.1.1] - 2024-08-03

- Fix attack type filter not working
- Fix being able to use certain equipment when it isn't unlocked yet

## [0.1.0] - 2024-08-02

- Add hero equipment and pet support to armies
- Add clan castle support to armies
- Add ability to save/bookmark armies
- Add new banners
- Add buy me a coffee support link
- Add unit tests
- Add "Create army" button on home page to make it more clear that users can create armies
- Display CHANGELOG.md on /changelog page
- Increase user army limit from 20 to 40

## [0.0.2] - 2024-07-14

- Fix `openModalAsync` always resolving with undefined (fixes the bug with not being able to delete army since confirm modal always returns false)
- Fix "load more" button sometimes showing when filters have been applied but when there's no more armies to load
- Fix certain usernames containing invalid characters which breaks the users account page (added stricter validation when editing username)
- Fix being able to spam "Create" button to create duplicated armies by accident
- Fix invalid static path when editing troop/townhall images from admin panel
- Add new "druid" troop

## [0.0.1] - 2024-07-13

- Initial release

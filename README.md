<h3 align="center">
  <img src="src/lib/assets/ui/swords.webp" alt="Logo" width="28.58" height="24" style="vertical-align: -6px;">
  Clash Armies
</h3>

<p align="center">
  <a href="https://svelte.dev/docs/svelte/overview">
    <img src="https://img.shields.io/badge/Svelte-FF3E00?style=flat&logo=svelte&logoColor=white" alt="Svelte badge">
  </a>
  <a href="https://svelte.dev/docs/kit/introduction">
    <img src="https://img.shields.io/badge/SvelteKit-%23f1413d.svg?logo=svelte&logoColor=white" alt="SvelteKit badge">
  </a>
  <a href="https://mariadb.org/">
    <img src="https://img.shields.io/badge/MariaDB-003545?logo=mariadb&logoColor=white" alt="MariaDB badge">
  </a>
  <a href="https://www.docker.com/">
    <img src="https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=fff" alt="Docker badge">
  </a>
  <a href="https://vite.dev/">
    <img src="https://img.shields.io/badge/Vite-646CFF?logo=vite&logoColor=fff" alt="Vite badge">
  </a>
  <a href="https://pnpm.io/">
    <img src="https://img.shields.io/badge/pnpm-F69220?logo=pnpm&logoColor=fff" alt="PNPM badge">
  </a>
</p>

<p align="center">
    The number one tool to find, create and share the best armies in the game - ranked live from real battles.
    <br />
    <a href="https://clasharmies.com">Live website</a>
    &middot;
    <a href="#screenshots">Screenshots</a>
    &middot;
    <a href="https://discord.gg/9wCmfXhZM6">Discord server</a>
</p>

<details>
  <summary>Table of contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About the project</a>
    </li>
    <li>
      <a href="#getting-started">Getting started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#installation">Installation</a></li>
        <li><a href="#setting-up-google-oauth">Setting up Google oAuth</a></li>
        <li><a href="#setting-up-live-meta">Setting up live meta</a></li>
        <li><a href="#setting-up-automatic-youtube-guides">Setting up automatic YouTube guides</a></li>
        <li><a href="#running-tests">Running tests</a></li>
      </ul>
    </li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#contact">Contact</a></li>
    <li><a href="#acknowledgments">Acknowledgments</a></li>
  </ol>
</details>

## About the project

[![Clash Armies home page](screenshots/homepage.webp)](https://clasharmies.com)

<details id="screenshots">
  <summary>More screenshots</summary>

  <a href="https://clasharmies.com/meta/town-hall-19">
    <img src="./screenshots/meta-town-hall.webp" alt="Clash Armies live meta town hall page">
    Live meta town hall page
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/meta/town-halls">
    <img src="./screenshots/live-meta-menu.webp" alt="Clash Armies live meta navigation menu">
    Live meta navigation menu
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/meta/town-hall-19">
    <img src="./screenshots/view-meta-army.webp" alt="Clash Armies live meta army page">
    Live meta army page (stats)
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/meta/town-hall-19">
    <img src="./screenshots/view-meta-army-guides.webp" alt="Clash Armies live meta army page (video guides)">
    Live meta army page (video guides)
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/meta/town-hall-19">
    <img src="./screenshots/view-meta-army-choices.webp" alt="Clash Armies live meta army page (choices)">
    Live meta army page (choices)
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/armies/popular">
    <img src="./screenshots/popular-armies.webp" alt="Clash Armies popular armies page">
    Popular armies page
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/army-builder">
    <img src="./screenshots/army-builder-details-and-units.webp" alt="Clash Armies army builder page focusing on army details and units">
    Army builder page (details+units)
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/army-builder">
    <img src="./screenshots/army-builder-heroes-and-guide.webp" alt="Clash Armies army builder page focusing on army heroes and equipment">
    Army builder page (heroes+equipment)
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/armies/browse">
    <img src="./screenshots/browse.webp" alt="Clash Armies browse page">
    Browse page
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/armies/town-halls">
    <img src="./screenshots/town-halls.webp" alt="Clash Armies town halls page">
    Town halls page
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/armies/popular">
    <img src="./screenshots/view-army.webp" alt="Clash Armies army page">
    Army page
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/armies/popular">
    <img src="./screenshots/view-army-comments.webp" alt="Clash Armies army page (comments)">
    Army page (comments)
  </a>
  <br />
  <br />

  <a href="https://clasharmies.com/armies/popular">
    <img src="./screenshots/filters.webp" alt="Clash Armies army filters">
    Army filters
  </a>
</details>

<br />

Clash Armies makes finding, learning and discussing Clash Of Clans army compositions and attacks as easy as possible.

Alongside armies shared by the community, the current meta is followed by tracking high ranked players via the official Clash Of Clans API and ranking the armies they actually win with.

- live meta: the best armies at every town hall (TH7 and up) taken from real ranked battles
  - ranked by 3-star rate across players, favouring armies proven by many players over a lucky few
  - army pages show live stats (3-star rate, average destruction, usage over time, etc...)
  - common choices players make within an army (support troops, heroes, equipment, pets, spells, siege machines, clan castle) with how often each is used and how it performs
  - find live meta armies by town hall or by a specific unit
- YouTube guides from popular creators automatically linked to armies matching the ones in their videos
- simple and convenient army viewer
  - easily copy an army link for sharing with others
  - open in game button which imports an army directly into Clash Of Clans
  - ability to vote on other users' armies and add/reply to comments
- interactive army builder for creating a full army (troops, spells, siege machines, clan castle, heroes, pets and equipment)
  - guide system allowing users to attach a formatted text or video guide describing exactly how to use an army
  - import from link feature allowing users to copy an army from in-game directly into the site
- various filterable pages and functionality to help make finding a community army easy, such as:
  - new and popular armies
  - browse pages (find armies by a specific unit or town hall)
  - filtering by exact parameters (by tag, has guide, has no equipment, includes specific combination of troops, etc...)

Join the [discord server](https://discord.gg/9wCmfXhZM6) to keep up to date with discussions, sneak peaks and releases!

## Getting Started

If you need help running Clash Armies locally, or have suggestions on improving the dev workflow, give me a message on discord/github.

### Prerequisites

- `pnpm` >= 12.14.0
- `node` >= 26.13.1
- `docker` >= 29.1.3
- `docker compose` >= 5.1.3

### Installation

1. Clone the repo
   ```bash
   git clone https://github.com/NinjaInShade/clash-armies.git
   ```
2. Create and populate `.env`, following `.env.example` as a guide ([see here](#setting-up-google-oauth) for setting up Google oAuth env variables)
3. Install dependencies
   ```bash
   pnpm i
   ```
4. Start the app
   ```sh
   pnpm start
   ```

### Setting up Google oAuth

To be able to run the app and have authentication, you currently need to create a google oAuth project and generate a client id and secret which you place in your `.env` file.

Setting this up is totally free. These are the steps:

- Go to the [Google API dashboard](https://console.cloud.google.com/apis/dashboard)
- Go to `credentials` and create an oAuth client id/secret. In the setup wizard add `http://localhost:5173` as an authorized javascript origin, and `http://localhost:5173/api/login/google/callback` as an authorized redirect URI.
- Go to `oAuth consent screen` and customize the oAuth consent screen to your liking

### Setting up live meta

Live meta is optional and is switched off when its env variable(s) aren't set (the rest of the app runs as normal).

Setting this up is totally free. These are the steps:

- Create an API token at the [Clash Of Clans developer portal](https://developer.clashofclans.com)
  - NOTE: tokens are locked to the IP address(es) you give when creating them, so for residential IPs that may change often, you may have to keep them up-to-date
- Set `COC_API_TOKEN` as the above token

Once set, the app starts discovering players and collecting their battles in the background, and the live meta pages fill in as battles are collected and ranked (hourly).

### Setting up automatic YouTube guides

Automatic YouTube guides is optional and is switched off when its env variable(s) aren't set (the rest of the app runs as normal).

Setting this up is totally free. These are the steps:

- Create a YouTube Data API v3 key in the [Google API dashboard](https://console.cloud.google.com/apis/dashboard)
- Set `YOUTUBE_API_KEY` as the above key

Once set, content creators will be scanned and matched to live meta and community armies (hourly).

### Running tests

Before running tests, you should create an `.env.test` file which largely can be the exact same as your `.env` file, but specifying a different `DB_PORT` is recommended.

You can run tests with the `pnpm run test` script, or `pnpm run test:coverage` which also generates a coverage report in `coverage/`.

Some users may enjoy the vitest visual web interface, which you can start and access via `pnpm run test:ui`.

## Contributing

Any contributions you make are **greatly appreciated**.

If you have a suggestion that would improve Clash Armies, don't hesitate to fork the repo and create a pull request. You can also open a github issue beforehand if you'd like to discuss anything.

## License

Distributed under the GNU General Public License version 3 (GPLv3) license. See [LICENSE](./LICENSE) for more information.

## Contact

- Email: support@clasharmies.com
- Discord: https://discord.gg/9wCmfXhZM6

## Acknowledgments

- [Clash API Developers discord](https://discord.gg/clashapi)
- [Official API](https://developer.clashofclans.com/#/)
- [ClashKing](https://github.com/ClashKingInc)
- [COC guide](https://coc.guide/)

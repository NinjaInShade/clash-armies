<script lang="ts">
	import { getContext } from 'svelte';
	import ImgArt from '#assets/ui/art-scene-charge.webp';
	import ImgLeafBadge from '#assets/ui/leaf-badge.webp';
	import ImgLeagueLegend from '#assets/ui/league-legend.webp';
	import ImgRankLegend from '#assets/ui/rank-legend-1.webp';
	import ImgSwords from '#assets/ui/swords.webp';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyCard from '#components/ArmyCard.svelte';
	import CreateArmyBanner from '#components/CreateArmyBanner.svelte';
	import TownHallLeaderCard from '#components/LiveMeta/TownHallLeaderCard.svelte';
	import TownHallLeaderEmptyCard from '#components/LiveMeta/TownHallLeaderEmptyCard.svelte';
	import LiveDot from '#components/Nav/LiveDot.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import { ArmyModel } from '#models/Army.svelte.ts';
	import { formatNumber } from '#shared/format.ts';
	import { formatCompactNumber } from '#shared/format.ts';
	import { sitePageMeta } from '#shared/pageMeta.ts';
	import { MIN_RANKED_TOWN_HALL } from '#shared/utils.ts';
	import type { AppState } from '#types';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();

	const app = getContext<AppState>('app');

	const newestArmies = $derived.by(() => {
		return data.newestArmies.map((army) => {
			return new ArmyModel(app.gameData, army);
		});
	});

	const townHalls = $derived.by(() => {
		const leaders = new Map(data.leaders.map((leader) => [leader.army.townHall, leader]));
		return app.gameData.townHalls
			.filter((th) => th.level >= MIN_RANKED_TOWN_HALL)
			.toReversed()
			.map((th) => ({ level: th.level, leader: leaders.get(th.level) }));
	});

	const stats = $derived([
		{ img: ImgSwords, value: data.stats.battlesThisWeek, label: 'battles this week' },
		{ img: ImgLeagueLegend, value: data.stats.trackedPlayers, label: 'top players tracked' },
		{ img: ImgRankLegend, value: data.stats.listedArmies, label: 'armies ranked' },
		{ img: ImgLeafBadge, value: data.stats.communityArmies, label: 'community armies' },
	]);
	const pageMeta = $derived(sitePageMeta(data.stats.battlesThisWeek, data.stats.trackedPlayers));
</script>

<PageMeta
	title="Best Clash of Clans Armies & Strategies"
	description="Discover the best Clash of Clans armies - ranked every hour from real top player battles. Find top armies for CWL, current meta strategies, rising comps, and more, to dominate every attack."
	canonical="/"
	ogTitle={pageMeta?.ogTitle}
	ogDescription={pageMeta?.ogDescription}
/>

<header class="home-hero">
	<div class="container">
		<div class="main">
			<div class="copy">
				<h1>Armies that<br /> actually win.<br /> <span>Right now.</span></h1>
				<p class="body">Ranked every hour from real ranked battles.<br /> Here's what's winning at every town hall.</p>
			</div>

			<div class="art-box">
				<figure class="art">
					<img src={ImgArt} alt="" width="1100" height="672" fetchpriority="high" />
					{#if data.stats.battlesThisWeek > 0}
						<figcaption>
							<LiveDot />
							<span>{formatCompactNumber(data.stats.battlesThisWeek)} battles analysed this week</span>
						</figcaption>
					{/if}
				</figure>
			</div>
		</div>

		<ul class="stats">
			{#each stats as stat (stat.label)}
				<li>
					<img src={stat.img} alt="" />
					<div>
						<strong>{formatCompactNumber(stat.value)}</strong>
						<small>{stat.label}</small>
					</div>
				</li>
			{/each}
		</ul>
	</div>
</header>

<section class="leaders">
	<div class="container">
		<header class="section-header">
			<h2>Best armies</h2>
			<ul class="facts">
				{@render viewAll(ARMY_PAGES.meta.townHalls.navOptions.href, 'All ranked armies')}
			</ul>
		</header>
		<ul class="leaders-list">
			{#each townHalls as townHall (townHall.level)}
				<li>
					{#if townHall.leader}
						<TownHallLeaderCard leader={townHall.leader} />
					{:else}
						<TownHallLeaderEmptyCard townHall={townHall.level} />
					{/if}
				</li>
			{/each}
		</ul>
	</div>
</section>

<section class="community">
	<div class="container">
		<header class="section-header">
			<div class="intro">
				<p class="eyebrow"><img src={ImgLeafBadge} alt="" /> Built by players</p>
				<h2>Learn from the <span>community</span></h2>
				<p class="body">The newest armies from the community, made and shared by real players</p>
			</div>
			<ul class="facts">
				{#if data.stats.communityArmies > 0}
					<li class="fact">
						<img src={ImgLeafBadge} alt="" />
						<div>
							<strong>{formatNumber(data.stats.communityArmies)}</strong>
							<small>community armies</small>
						</div>
					</li>
				{/if}
				{@render viewAll(ARMY_PAGES.community.latest.navOptions.href, 'All community armies')}
			</ul>
		</header>
		{#if newestArmies.length}
			<ul class="community-list">
				{#each newestArmies as model (model.id)}
					<ArmyCard {model} />
				{/each}
			</ul>
		{:else}
			<div class="no-armies">
				<img src={ImgLeafBadge} alt="" />
				<p><b>No community armies yet</b> Be the first to build one and share it!</p>
			</div>
		{/if}

		<div class="create-army">
			<CreateArmyBanner />
		</div>
	</div>
</section>

{#snippet viewAll(href: string, description: string)}
	<li>
		<a class="fact view-all" {href}>
			<strong>
				View all
				<svg viewBox="0 0 10 9" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
					<path d="M1 4.5H9M9 4.5L5.8 1.5M9 4.5L5.8 7.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
				</svg>
			</strong>
			<small>{description}</small>
		</a>
	</li>
{/snippet}

<style>
	section {
		padding: 40px var(--side-padding);
	}

	.section-header {
		display: flex;
		flex-flow: row wrap;
		align-items: flex-end;
		justify-content: space-between;
		gap: 16px 32px;
		margin-bottom: 20px;
	}

	.home-hero {
		--fade-l: 20%;
		--divider: 1px dashed var(--grey-500);

		padding: 0 var(--side-padding);
		/* NOTE: OG images have their own copy of this background (see `#server/og/components/LavaBackground.svelte`), so consider updating them too */
		background:
			linear-gradient(90deg, var(--grey-600) 30%, hsl(0 0% var(--fade-l) / 0.85) 60%, hsl(0 0% var(--fade-l) / 0.6)),
			linear-gradient(0deg, var(--grey-600) 0%, transparent 40%),
			url('../lib/assets/ui/bg-lava.webp') right 55% / cover no-repeat;
		overflow-x: clip;

		& .main {
			display: flex;
			align-items: center;
			justify-content: space-between;
			gap: 32px;
			padding: 88px 0;
		}

		& .copy {
			display: flex;
			flex-flow: column nowrap;
			align-items: flex-start;
			gap: 16px;
			min-width: 0;
			max-width: 720px;
		}

		& h1 {
			text-wrap: balance;
			font-size: min(var(--h1), calc((100vw - 2 * var(--side-padding)) / 7.7));

			& span {
				font-size: inherit;
				line-height: var(--h1-lh);
				white-space: nowrap;
			}
		}

		& .body {
			max-width: 480px;
		}

		& .art-box {
			flex-shrink: 0;
			width: min(500px, 46vw);
		}

		& .art {
			position: relative;
			padding: 6px;
			border: 1px dashed var(--grey-400);
			border-radius: 12px;
			background-color: hsl(0 0% 10% / 0.85);
			box-shadow: 0 24px 48px hsl(0 0% 0% / 0.55);
			transform: rotate(2.5deg);

			& img {
				display: block;
				width: 100%;
				height: auto;
				aspect-ratio: 16 / 10;
				object-fit: cover;
				border-radius: 8px;
			}
		}

		& figcaption {
			--live-dot-size: 7px;

			position: absolute;
			left: 18px;
			bottom: 18px;
			display: flex;
			align-items: center;
			gap: 8px;
			max-width: calc(100% - 36px);
			padding: 8px 12px;
			border: 1px dashed var(--grey-500);
			border-radius: 8px;
			background-color: hsl(0 0% 8% / 0.85);
			backdrop-filter: blur(4px);

			& span {
				color: var(--grey-100);
				font-size: 13px;
				line-height: 16px;
				font-weight: 600;
			}
		}

		& .stats {
			display: grid;
			grid-template-columns: repeat(4, minmax(0, 1fr));
			border-top: var(--divider);

			& li {
				display: flex;
				align-items: center;
				gap: 10px;
				padding: 24px 16px;

				&:not(:first-child) {
					border-left: var(--divider);
				}
			}

			& img {
				flex-shrink: 0;
				width: 30px;
				height: 30px;
				object-fit: contain;
			}

			& div {
				display: flex;
				flex-flow: row wrap;
				align-items: baseline;
				gap: 0 6px;
				min-width: 0;
			}

			& strong {
				font-family: 'Clash';
				font-size: 20px;
				line-height: 22px;
				color: var(--grey-100);
			}

			& small {
				color: var(--grey-400);
				font-size: 13px;
				line-height: 16px;
				font-weight: 500;
			}
		}
	}

	.leaders {
		background-color: var(--grey-700);
		border-top: 1px dashed var(--grey-500);
		border-bottom: 1px dashed var(--grey-500);

		& .section-header {
			margin-bottom: 12px;
		}
	}

	.leaders-list,
	.community-list {
		display: flex;
		flex-flow: column nowrap;
		gap: 10px;
	}

	.community {
		padding-bottom: 48px;

		& .intro {
			display: flex;
			flex-flow: column nowrap;
			gap: 6px;
			max-width: 480px;
		}

		& .eyebrow {
			display: flex;
			align-items: center;
			gap: 8px;
			color: var(--grey-400);
			font-size: 12px;
			line-height: 14px;
			font-weight: 700;
			text-transform: uppercase;
			letter-spacing: 0.05em;

			& img {
				width: auto;
				height: 18px;
			}
		}

		& h2 span {
			font-size: inherit;
			line-height: inherit;
		}

		& .body {
			color: var(--grey-400);
			text-wrap: balance;
		}
	}

	.facts {
		display: flex;
		flex-flow: row wrap;
		gap: 8px;
	}

	.fact {
		display: flex;
		align-items: center;
		gap: 10px;
		height: 100%;
		min-width: 0;
		padding: 10px 14px;
		background-color: var(--grey-800);
		border: 1px dashed var(--grey-500);
		border-radius: 6px;

		& img {
			width: 28px;
			height: 28px;
			object-fit: contain;
		}

		& div {
			display: flex;
			flex-flow: column nowrap;
			gap: 1px;
			min-width: 0;
		}

		& strong {
			font-family: 'Clash';
			font-size: 20px;
			line-height: 22px;
			color: var(--grey-100);
		}

		& small {
			color: var(--grey-400);
			font-size: 12px;
			line-height: 14px;
			font-weight: 500;
		}
	}

	.view-all {
		flex-flow: column nowrap;
		align-items: flex-start;
		gap: 0;
		padding: 10px 16px;
		transition: border-color 0.15s ease-in-out;

		&:hover {
			border-color: var(--grey-100);
		}

		& strong {
			display: flex;
			align-items: center;
			gap: 6px;
			white-space: nowrap;
		}

		& svg {
			width: auto;
			height: 11px;
		}
	}

	.no-armies {
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 24px;
		background-color: var(--grey-800);
		border: 1px dashed var(--grey-500);
		border-radius: 8px;

		& img {
			flex-shrink: 0;
			width: 40px;
			height: auto;
		}

		& p {
			color: var(--grey-400);
		}

		& b {
			display: block;
			color: var(--grey-100);
			font-weight: 600;
		}
	}

	.create-army {
		margin-top: 16px;
	}

	@media (max-width: 975px) {
		.home-hero {
			background:
				linear-gradient(90deg, hsl(0 0% var(--fade-l) / 0.97) 0%, hsl(0 0% var(--fade-l) / 0.92) 55%, hsl(0 0% var(--fade-l) / 0.78) 100%),
				linear-gradient(0deg, var(--grey-600) 0%, transparent 30%),
				url('../lib/assets/ui/bg-lava.webp') 52% 72% / auto 135% no-repeat;

			& .main {
				flex-flow: column nowrap;
				align-items: stretch;
				gap: 40px;
				padding-bottom: 0;
			}

			& .art-box {
				width: auto;
				max-width: calc(720px + 2 * 18px);
				margin: 0 -18px;
				padding: 6px 22px 0 22px;
				mask-image: linear-gradient(0deg, transparent 0, #000 48px);
			}

			& .art {
				margin-bottom: -18px;
				transform: rotate(-1.5deg);
			}

			& figcaption {
				top: 16px;
				bottom: auto;
			}

			& .stats {
				grid-template-columns: repeat(2, minmax(0, 1fr));

				& li:nth-child(odd) {
					border-left: none;
				}

				& li:nth-child(n + 3) {
					border-top: var(--divider);
				}
			}
		}
	}

	@media (max-width: 500px) {
		.home-hero {
			& .main {
				padding-top: 56px;
			}

			& .body br {
				display: none;
			}

			& .stats {
				& li {
					gap: 8px;
					padding: 24px 8px;
				}

				& img {
					width: 24px;
					height: 24px;
				}

				& div {
					flex-flow: column nowrap;
					align-items: flex-start;
				}
			}
		}

		.community .facts {
			flex-wrap: nowrap;
			width: 100%;

			& > li {
				flex: 1 1 0;
				min-width: 0;
			}
		}
	}
</style>

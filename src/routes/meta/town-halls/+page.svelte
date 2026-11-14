<script lang="ts">
	import { getContext } from 'svelte';
	import { ARMY_PAGES } from '#client/pages.ts';
	import Banner from '#components/Armies/Banner.svelte';
	import LinkGrid from '#components/Armies/LinkGrid.svelte';
	import { MIN_RANKED_TOWN_HALL } from '#shared/utils.ts';
	import type { AppState } from '#types';

	const pageMeta = ARMY_PAGES.meta.townHalls;

	const app = getContext<AppState>('app');

	const links = $derived(
		app.gameData.townHalls
			.filter((th) => th.level >= MIN_RANKED_TOWN_HALL)
			.toReversed()
			.map((th) => ARMY_PAGES.meta.townHall(th.level).navOptions)
	);
</script>

<svelte:head>
	<title>ClashArmies • Live Meta for every Town Hall - Clash of Clans</title>
	<meta
		name="description"
		content="Browse the Clash of Clans armies top players win with, by Town Hall. Real armies from real top-player battles, updated every hour."
	/>
	<link rel="canonical" href="https://clasharmies.com/meta/town-halls" />
</svelte:head>

<section class="town-halls">
	<div class="container">
		<Banner {...pageMeta.bannerOptions} />
		<div class="links">
			<LinkGrid {links} --mobile-col-width="175px" />
		</div>
	</div>
</section>

<style>
	.town-halls {
		padding: 24px var(--side-padding) 32px var(--side-padding);
		flex: 1 0 0px;
	}

	.links {
		margin-top: 10px;
	}
</style>

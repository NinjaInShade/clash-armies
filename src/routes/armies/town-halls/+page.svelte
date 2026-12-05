<script lang="ts">
	import { getContext } from 'svelte';
	import { ARMY_PAGES } from '#client/pages.ts';
	import Banner from '#components/Armies/Banner.svelte';
	import LinkGrid from '#components/Armies/LinkGrid.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { AppState } from '#types';

	const app = getContext<AppState>('app');
	const pageMeta = ARMY_PAGES.community.townHalls;

	const links = $derived(app.gameData.townHalls.toReversed().map((th) => ARMY_PAGES.community.townHall(th.level).navOptions));
</script>

<PageMeta
	title="Best Clash of Clans Armies for every Town Hall"
	description="Browse Clash of Clans armies by Town Hall. Select a Town Hall level to view powerful attack strategies."
	canonical="/armies/town-halls"
/>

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

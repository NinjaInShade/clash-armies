<script lang="ts">
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const pageMeta = ARMY_PAGES.community.popular;
</script>

<PageMeta
	title="Top Rated Clash of Clans Armies - Most popular strategies"
	description="Browse the most popular Clash of Clans armies. Find what's working best across all Town Hall levels, for war, farming, and more!"
	canonical="/armies/popular"
	paginated
/>

<section class="armies">
	<div class="container">
		<ArmyList data={data.armies} total={data.total} bannerOptions={pageMeta.bannerOptions} allowSearch allowFilters />
	</div>
</section>

<style>
	.armies {
		padding: 16px var(--side-padding) 32px var(--side-padding);
	}
</style>

<script lang="ts">
	import { page } from '$app/state';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import NotEnoughData from '#components/Armies/NotEnoughData.svelte';
	import PaginatedCanonical from '#components/Armies/PaginatedCanonical.svelte';
	import NoMoreArmiesBanner from '#components/LiveMeta/NoMoreArmiesBanner.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const pageMeta = $derived(ARMY_PAGES.meta[data.type](data.name));
</script>

<svelte:head>
	<title>ClashArmies • {data.name} meta - armies top players win with - Clash of Clans</title>
	<meta
		name="description"
		content="Browse {data.name} armies winning the most ranked battles right now, for every town hall. Real armies from real top-player battles, updated every hour."
	/>
</svelte:head>

<PaginatedCanonical href="https://clasharmies.com/meta/{page.params.type}/{page.params.slug}" />

<section class="armies">
	<div class="container">
		<ArmyList
			data={data.armies}
			total={data.total}
			bannerOptions={pageMeta.bannerOptions}
			allowSearch
			allowFilters={{ showTagsFilter: false, showGuideFilter: false }}
		>
			{#snippet emptyState()}
				<NotEnoughData description="Still collecting top player battles! The best {data.name} armies will start showing up soon. Check back later!" />
			{/snippet}
			{#snippet footer()}
				<NoMoreArmiesBanner communityHref="/armies/{page.params.type}/{page.params.slug}" />
			{/snippet}
		</ArmyList>
	</div>
</section>

<style>
	.armies {
		padding: 16px var(--side-padding) 32px var(--side-padding);
	}
</style>

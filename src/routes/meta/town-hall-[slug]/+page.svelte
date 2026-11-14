<script lang="ts">
	import { page } from '$app/state';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import NotEnoughData from '#components/Armies/NotEnoughData.svelte';
	import PaginatedCanonical from '#components/Armies/PaginatedCanonical.svelte';
	import NoMoreArmiesBanner from '#components/LiveMeta/NoMoreArmiesBanner.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const townHall = $derived(+page.params.slug!);
	const pageMeta = $derived(ARMY_PAGES.meta.townHall(townHall));
</script>

<svelte:head>
	<title>ClashArmies • Town hall {townHall} meta - armies top players win with - Clash of clans</title>
	<meta
		name="description"
		content="Browse Town Hall {townHall} armies winning the most ranked battles right now. Real TH{townHall} armies from real top-player battles, updated every hour."
	/>
</svelte:head>

<PaginatedCanonical href="https://clasharmies.com/meta/town-hall-{townHall}" />

<section class="armies">
	<div class="container">
		<ArmyList
			data={data.armies}
			total={data.total}
			bannerOptions={pageMeta.bannerOptions}
			allowSearch
			allowFilters={{ showTHFilter: false, showTagsFilter: false, showGuideFilter: false }}
		>
			{#snippet emptyState()}
				<NotEnoughData description="Still collecting top player battles! The best town hall {townHall} armies will start showing up soon. Check back later!" />
			{/snippet}
			{#snippet footer()}
				<NoMoreArmiesBanner communityHref="/armies/town-hall-{townHall}" />
			{/snippet}
		</ArmyList>
	</div>
</section>

<style>
	.armies {
		padding: 16px var(--side-padding) 32px var(--side-padding);
	}
</style>

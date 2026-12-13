<script lang="ts">
	import { page } from '$app/state';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import NotEnoughData from '#components/Armies/NotEnoughData.svelte';
	import NoMoreArmiesBanner from '#components/LiveMeta/NoMoreArmiesBanner.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const townHall = $derived(+page.params.slug!);
	const armyPage = $derived(ARMY_PAGES.meta.townHall(townHall));
</script>

<PageMeta
	title="Town hall {townHall} meta - armies top players win with - Clash of clans"
	description="Browse Town Hall {townHall} armies winning the most ranked battles right now. Real TH{townHall} armies from real top-player battles, updated every hour."
	canonical="/meta/town-hall-{townHall}"
	paginated
	ogTitle={data.pageMeta?.ogTitle}
	ogDescription={data.pageMeta?.ogDescription}
	ogImage={data.ogImage}
/>

<section class="armies">
	<div class="container">
		<ArmyList
			data={data.armies}
			total={data.total}
			bannerOptions={armyPage.bannerOptions}
			allowSearch
			allowFilters={{ showTHFilter: false, showTagsFilter: false }}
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

<script lang="ts">
	import { page } from '$app/state';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import NotEnoughData from '#components/Armies/NotEnoughData.svelte';
	import NoMoreArmiesBanner from '#components/LiveMeta/NoMoreArmiesBanner.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const armyPage = $derived(ARMY_PAGES.meta[data.type](data.name));
</script>

<PageMeta
	title="{data.name} meta - armies top players win with - Clash of Clans"
	description="Browse {data.name} armies winning the most ranked battles right now, for every town hall. Real armies from real top-player battles, updated every hour."
	canonical="/meta/{page.params.type}/{page.params.slug}"
	paginated
	ogTitle={data.pageMeta?.ogTitle}
	ogDescription={data.pageMeta?.ogDescription}
/>

<section class="armies">
	<div class="container">
		<ArmyList data={data.armies} total={data.total} bannerOptions={armyPage.bannerOptions} allowSearch allowFilters={{ showTagsFilter: false }}>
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

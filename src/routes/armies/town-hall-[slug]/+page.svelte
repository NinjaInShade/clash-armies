<script lang="ts">
	import { page } from '$app/state';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const townHall = $derived(+page.params.slug!);
	const armyPage = $derived(ARMY_PAGES.community.townHall(townHall));
</script>

<PageMeta
	title="Best town hall {townHall} armies - Clash of Clans"
	description="Browse top performing Town Hall {townHall} armies. Perfect your TH{townHall} attacks for war, farming, and CWL with tested strategies."
	canonical="/armies/town-hall-{townHall}"
	paginated
/>

<section class="armies">
	<div class="container">
		<ArmyList data={data.armies} total={data.total} bannerOptions={armyPage.bannerOptions} allowSearch allowFilters={{ showTHFilter: false }} />
	</div>
</section>

<style>
	.armies {
		padding: 16px var(--side-padding) 32px var(--side-padding);
	}
</style>

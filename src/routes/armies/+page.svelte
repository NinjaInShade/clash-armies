<script lang="ts">
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const pageMeta = ARMY_PAGES.community.latest;
</script>

<PageMeta
	title="Find Clash of Clans armies by troops, TH Level & Strategy!"
	description="Browse hundreds of user-created Clash of Clans armies. Filter by town hall, strategy, troop types, and more to find the perfect attack for any war or farming goal."
	canonical="/armies"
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

<script lang="ts">
	import { ARMY_PAGES } from '#client/pages.ts';
	import Banner from '#components/Armies/Banner.svelte';
	import BrowseSections from '#components/Armies/BrowseSections.svelte';
	import NotEnoughData from '#components/Armies/NotEnoughData.svelte';
	import { UNIT_PAGE_TYPES, type UnitPageSegment } from '#shared/utils.ts';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const pageMeta = ARMY_PAGES.meta.browse;

	const SECTIONS: { title: string; segment: UnitPageSegment }[] = [
		{ title: 'Heroes', segment: 'heroes' },
		{ title: 'Troops', segment: 'troops' },
		{ title: 'Spells', segment: 'spells' },
		{ title: 'Siege Machines', segment: 'sieges' },
		{ title: 'Equipment', segment: 'equipment' },
		{ title: 'Pets', segment: 'pets' },
	];

	// Only what armies on listings use, so every link has armies
	const sections = $derived.by(() => {
		return SECTIONS.map(({ title, segment }) => ({
			title,
			links: data.used[segment].map((name) => ARMY_PAGES.meta[UNIT_PAGE_TYPES[segment]](name).navOptions),
		}));
	});
	const isEmpty = $derived(sections.every((section) => !section.links.length));
</script>

<svelte:head>
	<title>ClashArmies • Browse Clash of Clans Meta Armies by unit</title>
	<meta
		name="description"
		content="Browse the Clash of Clans armies top players win with by Hero, Equipment, Pet, Troop, Spell and Siege machine. Real armies from real top-player battles, updated every hour."
	/>
	<link rel="canonical" href="https://clasharmies.com/meta/browse" />
</svelte:head>

<section class="browse">
	<div class="container">
		<Banner {...pageMeta.bannerOptions} />
		{#if isEmpty}
			<NotEnoughData description="Still collecting top player battles! The best armies will start showing up soon. Check back later!" />
		{:else}
			<BrowseSections {sections} />
		{/if}
	</div>
</section>

<style>
	.browse {
		padding: 24px var(--side-padding) 32px var(--side-padding);
		flex: 1 0 0px;
	}
</style>

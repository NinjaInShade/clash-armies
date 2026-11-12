<script lang="ts">
	import { page } from '$app/state';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyList from '#components/Armies/ArmyList.svelte';
	import PaginatedCanonical from '#components/Armies/PaginatedCanonical.svelte';
	import type { UnitPageType } from '#shared/utils.ts';
	import type { PageData } from './$types';

	/** What each type of unit is called in page descriptions */
	const NOUNS: Record<UnitPageType, string> = {
		hero: 'hero',
		troop: 'troop',
		spell: 'spell',
		siege: 'siege machine',
		equipment: 'equipment',
		pet: 'pet',
	};

	const { data }: { data: PageData } = $props();

	const pageMeta = $derived(ARMY_PAGES.community[data.type](data.name));

	const head = $derived.by(() => {
		const { name, type } = data;
		if (type === 'spell') {
			return {
				title: `Best ${name} spell armies`,
				description: `Browse top performing ${name} spell armies. Find the best Clash of Clans strategies with the ${name} spell.`,
			};
		}
		return {
			title: `Best ${name} armies`,
			description: `Browse top performing ${name} armies. Find the best Clash of Clans strategies featuring the ${name} ${NOUNS[type]}.`,
		};
	});
</script>

<svelte:head>
	<title>ClashArmies • {head.title} - Clash of Clans</title>
	<meta name="description" content={head.description} />
</svelte:head>

<PaginatedCanonical href="https://clasharmies.com/armies/{page.params.type}/{page.params.slug}" />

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

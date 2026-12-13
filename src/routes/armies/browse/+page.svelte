<script lang="ts">
	import { getContext } from 'svelte';
	import { ARMY_PAGES } from '#client/pages.ts';
	import Banner from '#components/Armies/Banner.svelte';
	import BrowseSections from '#components/Armies/BrowseSections.svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import type { AppState } from '#types';

	const app = getContext<AppState>('app');
	const armyPage = ARMY_PAGES.community.browse;

	const sections = $derived.by(() => {
		const { index, unitsByType, equipment, pets } = app.gameData;
		return [
			{ title: 'Heroes', links: index.heroes.names.map((hero) => ARMY_PAGES.community.hero(hero).navOptions) },
			{ title: 'Troops', links: unitsByType.Troop.map((troop) => ARMY_PAGES.community.troop(troop.name).navOptions) },
			{ title: 'Spells', links: unitsByType.Spell.map((spell) => ARMY_PAGES.community.spell(spell.name).navOptions) },
			{ title: 'Siege Machines', links: unitsByType.Siege.map((siege) => ARMY_PAGES.community.siege(siege.name).navOptions) },
			{ title: 'Equipment', links: equipment.map((eq) => ARMY_PAGES.community.equipment(eq.name).navOptions) },
			{ title: 'Pets', links: pets.map((pet) => ARMY_PAGES.community.pet(pet.name).navOptions) },
		];
	});
</script>

<PageMeta
	title="Browse Clash of Clans Armies by unit"
	description="Browse the best Clash of Clans armies by Hero, Equipment, Pet, Troop, Spell and Siege machine."
	canonical="/armies/browse"
/>

<section class="browse">
	<div class="container">
		<Banner {...armyPage.bannerOptions} />
		<BrowseSections {sections} />
	</div>
</section>

<style>
	.browse {
		padding: 24px var(--side-padding) 32px var(--side-padding);
		flex: 1 0 0px;
	}
</style>

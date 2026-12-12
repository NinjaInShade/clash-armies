<script lang="ts">
	import { page } from '$app/state';
	import { onMount, getContext, untrack } from 'svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import ViewArmy from '#components/ViewArmy.svelte';
	import { ArmyModel } from '#models/Army.svelte.ts';
	import { PAGE_VIEW_METRIC } from '#shared/utils.ts';
	import type { AppState } from '#types';
	import type { PageData } from './$types';

	const { data }: { data: PageData } = $props();
	const { army } = $derived(data);

	const app = getContext<AppState>('app');
	const model = $derived.by(() => {
		void army;
		return untrack(() => new ArmyModel(app.gameData, army));
	});
	const stats = $derived(model.getStats());

	const title = $derived(`${model.name} • TH${model.townHall} ${stats.type} army attack strategy`);
	const metaDescription = $derived.by(getMetaDescription);
	const ogTitle = $derived(`${model.name}: A powerful Clash of Clans TH${model.townHall} ${stats.type} attack army`);
	const ogDescription = $derived(metaDescription);

	onMount(() => {
		app.http.post('/api/armies/metrics', { metric: PAGE_VIEW_METRIC, armyId: army.id }).catch(() => {});
	});

	// TODO: this function is not well implemented, but it's late and works well enough for now...
	function getMetaDescription() {
		let description = `${model.name}: A powerful Clash of Clans TH${model.townHall} ${stats.type} attack army. Learn this strategy with a full troop, spell`;
		if (stats.hasClanCastle) {
			description += ', clan castle';
		}
		if (stats.hasHeroes) {
			description += ' and hero';
		}
		description += ' composition';
		if (stats.hasGuide) {
			description += ', along with an in-depth guide';
		}
		description += '!';
		return description;
	}
</script>

<PageMeta {title} description={metaDescription} canonical="/armies/{page.params.slug}" {ogTitle} {ogDescription} ogImage={data.ogImage} />

<section class="army">
	<div class="container">
		<ViewArmy {army} liveMeta={data.liveMeta} liveMetaArmyOptions={data.liveMetaArmyOptions} videoGuides={data.videoGuides} />
	</div>
</section>

<style>
	.army {
		padding: 24px var(--side-padding) 32px var(--side-padding);
		flex: 1 0 0px;

		@media (max-width: 500px) {
			padding: 16px var(--side-padding) 24px var(--side-padding);
		}
	}
</style>

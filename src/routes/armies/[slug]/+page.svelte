<script lang="ts">
	import { page } from '$app/state';
	import { onMount, getContext, untrack } from 'svelte';
	import PageMeta from '#components/PageMeta.svelte';
	import ViewArmy from '#components/ViewArmy.svelte';
	import { ArmyModel } from '#models/Army.svelte.ts';
	import { communityArmyPageMeta, liveMetaArmyPageMeta } from '#shared/pageMeta.ts';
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
	const pageMeta = $derived.by(() => {
		if (army.source === 'api') {
			return liveMetaArmyPageMeta(army, data.liveMeta);
		} else {
			return communityArmyPageMeta(army);
		}
	});

	onMount(() => {
		app.http.post('/api/armies/metrics', { metric: PAGE_VIEW_METRIC, armyId: army.id }).catch(() => {});
	});
</script>

<PageMeta {title} description={pageMeta.description} ogDescription={pageMeta.ogDescription} canonical="/armies/{page.params.slug}" ogImage={data.ogImage} />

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

<svelte:options css="injected" />

<script lang="ts">
	import type { ArmyModel } from '#models/Army.svelte.ts';
	import { imageSrc } from '../assets.ts';
	import { armyPanelLayout, CARD_GAP, HERO_GAP, PANEL_PADDING, ROW_GAP } from '../layout.ts';
	import { campUnits, capped } from '../utils.ts';
	import HeroGroup, { canHavePets } from './HeroGroup.svelte';
	import MoreCount from './MoreCount.svelte';
	import UnitDisplay from './UnitDisplay.svelte';

	type Props = { model: ArmyModel; width: number; height: number };
	const { model, width, height }: Props = $props();

	const units = $derived(campUnits(model.units));
	const heroes = $derived(model.gameData.index.heroes.names.filter((hero) => model.hasHero(hero)));
	const cc = $derived(campUnits(model.ccUnits));

	const layout = $derived(armyPanelLayout({ width, height }, { units: units.length, heroes: heroes.length, cc: cc.length, pets: canHavePets(model) }));
	const size = $derived(layout.size);
	const shownUnits = $derived(capped(units, layout.units.capacity));
	const shownHeroes = $derived(capped(heroes, layout.heroes.capacity));
	const shownCc = $derived(capped(cc, layout.cc.capacity));
</script>

{#snippet more(count: number)}
	{#if count}
		<MoreCount {count} {size} />
	{/if}
{/snippet}

<div class="panel units-panel" style:width="{width}px" style:height="{height}px" style:padding="{PANEL_PADDING}px" style:gap="{ROW_GAP}px">
	{#if units.length}
		<div class="units" style:gap="{CARD_GAP}px" style:max-width="{layout.units.maxWidth}px">
			{#each shownUnits.shown as unit (unit.info.name)}
				<UnitDisplay unit={unit.info} {size} amount={unit.amount} />
			{/each}
			{@render more(shownUnits.more)}
		</div>
	{:else}
		<div class="empty">No troops or spells</div>
	{/if}
	{#if heroes.length}
		<div class="heroes" style:row-gap="{CARD_GAP}px" style:column-gap="{HERO_GAP}px" style:max-width="{layout.heroes.maxWidth}px">
			{#each shownHeroes.shown as hero (hero)}
				<HeroGroup {model} {hero} {size} />
			{/each}
			{@render more(shownHeroes.more)}
		</div>
	{/if}
	{#if cc.length}
		<div class="cc" style:gap="{CARD_GAP}px" style:max-width="{layout.cc.maxWidth}px">
			<div class="clan-castle" style:width="{size}px" style:height="{size}px">
				<img src={imageSrc('ui', 'clanCastle')} width={size - 8} height={size - 8} alt="" />
			</div>
			{#each shownCc.shown as unit (unit.info.name)}
				<UnitDisplay unit={unit.info} {size} amount={unit.amount} />
			{/each}
			{@render more(shownCc.more)}
		</div>
	{/if}
</div>

<style>
	.units-panel {
		display: flex;
		flex-direction: column;

		& .units,
		& .heroes,
		& .cc {
			display: flex;
			flex-wrap: wrap;
		}

		& .empty {
			color: var(--grey-400);
			font-size: 24px;
		}

		& .clan-castle {
			display: flex;
			flex-shrink: 0;
			align-items: center;
			justify-content: center;
			background-color: #3d3d3d;
			border-radius: 4px;
			padding: 4px;
		}
	}
</style>

<script lang="ts">
	import { getContext } from 'svelte';
	import ImgClanCastle from '#assets/ui/clan-castle.webp';
	import type { ArmyModel } from '#models/Army.svelte.ts';
	import type { AppState } from '#types';
	import HeroDisplay from './HeroDisplay.svelte';

	type Props = {
		model: ArmyModel;
	};
	const { model }: Props = $props();

	const app = getContext<AppState>('app');
</script>

{#if model.ccUnits.length > 0}
	<li class="clan-castle">
		<img src={ImgClanCastle} alt="Clash of clans clan castle" title="Has clan castle" />
	</li>
{/if}
{#each app.gameData.index.heroes.names as hero (hero)}
	{#if model.hasHero(hero)}
		<li>
			<HeroDisplay name={hero} />
		</li>
	{/if}
{/each}

<style>
	/* NOTE: OG images have their own copy of these styles (see `#server/og/components/ArmyPanel.svelte`), so consider updating them too */
	.clan-castle {
		display: flex;
		align-items: center;
		justify-content: center;
		background-color: #3d3d3d;
		border-radius: 4px;
		padding: 4px;
		width: var(--unit-size);

		& img {
			max-height: calc(var(--unit-size) - 8px);
			width: auto;
		}
	}
</style>

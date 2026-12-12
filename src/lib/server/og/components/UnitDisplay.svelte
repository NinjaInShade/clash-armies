<svelte:options css="injected" />

<script lang="ts">
	import type { Unit } from '#shared/gameData.ts';
	import { imageSrc } from '../assets.ts';

	type Props = { unit: Unit; size: number; amount?: number };
	const { unit, size, amount }: Props = $props();
	const { name, type, isSuper, isSquad } = $derived(unit);
</script>

<div class="unit-display {type} {isSuper ? 'Super' : ''} {isSquad ? 'Squad' : ''}" style:width="{size}px" style:height="{size}px">
	<img src={imageSrc('units', name)} width={size} height={size} alt="" />
	{#if amount}
		<div class="unit-amount clash" style:font-size="{Math.round(size * 0.25)}px">x{amount}</div>
	{/if}
</div>

<style>
	.unit-display {
		position: relative;
		flex-shrink: 0;
		border-radius: 6px;
		overflow: hidden;
		background: radial-gradient(ellipse 85% 75% at 50% 58%, var(--card-centre) 0%, var(--card-edge) 100%);

		&.Troop,
		&.Siege {
			--card-centre: hsl(203, 100%, 66%);
			--card-edge: hsl(207, 64%, 45%);
		}

		&.Spell {
			--card-centre: hsl(252, 68%, 62%);
			--card-edge: hsl(251, 65%, 57%);
		}

		&.Super {
			--card-centre: hsl(2, 45%, 47%);
			--card-edge: hsl(357, 51%, 27%);
		}

		&.Squad {
			--card-centre: hsl(100, 55%, 56%);
			--card-edge: hsl(103, 45%, 38%);
		}

		& .unit-amount {
			position: absolute;
			top: 3px;
			left: 5px;
		}
	}
</style>

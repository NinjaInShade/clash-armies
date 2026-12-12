<script lang="ts">
	import { getContext } from 'svelte';
	import { equipmentImgURL } from '#client/assets.ts';
	import type { AppState } from '#types';

	type Props = {
		name: string;
		/**
		 * Title to use for the card
		 * @default props.name
		 */
		title?: string;
		amount?: number;
		level?: number;
	};
	const { name, amount, level, title }: Props = $props();
	const app = getContext<AppState>('app');
	const appEq = $derived(app.gameData.index.equipment.byName(name));
	const rarity = $derived(appEq?.rarity ?? 'common');
	const levels = $derived(appEq?.levels ?? []);
	const isMaxLevel = $derived(level === Math.max(...levels.map((x) => x.level)));
</script>

<div class="display {rarity}" title={title ?? name}>
	{#if amount}
		<b class="amount">x{amount}</b>
	{/if}
	{#if level && level > 0}
		<b class="lvl" class:max={isMaxLevel}>{level}</b>
	{/if}
	<img src={equipmentImgURL(name, 'small')} alt={name} />
</div>

<style>
	/* NOTE: OG images have their own copy of these styles (see `#server/og/components/HeroGroup.svelte`), so consider updating them too */
	.display {
		position: relative;
		display: flex;
		flex-flow: column nowrap;
		align-items: center;
		border-radius: 6px;
		overflow: hidden;
		height: 100%;
		width: 100%;
		user-select: none;
		background: rgb(16, 124, 198);
		background: linear-gradient(315deg, rgba(16, 124, 198, 1) 0%, rgba(48, 184, 253, 1) 100%);
	}
	.display.epic {
		background: rgb(146, 40, 202);
		background: linear-gradient(315deg, rgba(146, 40, 202, 1) 0%, rgba(187, 65, 245, 1) 100%);
	}
	.display.legendary {
		background: rgb(246, 148, 33);
		background: linear-gradient(315deg, rgba(246, 148, 33, 1) 0%, rgba(254, 219, 85, 1) 100%);
	}

	.amount {
		font-family: 'Clash', sans-serif;
		-webkit-text-stroke: var(--txt-stroke-dark);
		text-shadow: var(--txt-shadow-dark);
		color: var(--grey-100);
		position: absolute;
		font-size: var(--unit-amount-size, 2em);
		left: 4px;
		top: 4px;
	}

	.lvl {
		font-family: 'Clash', sans-serif;
		-webkit-text-stroke: var(--txt-stroke-dark);
		text-shadow: var(--txt-shadow-dark);
		background-color: var(--grey-700);
		color: var(--grey-100);
		position: absolute;
		border-radius: 4px;
		font-size: var(--unit-lvl-size, 0.75em);
		padding: 3px;
		bottom: 4px;
		left: 4px;
	}
	.lvl.max {
		text-shadow: var(--txt-shadow);
		background-color: #f5ab3d;
	}

	img {
		pointer-events: none;
		display: block;
		height: var(--unit-size, 100%);
		width: var(--unit-size, 100%);
	}
</style>

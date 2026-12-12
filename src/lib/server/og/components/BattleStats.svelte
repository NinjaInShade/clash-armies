<svelte:options css="injected" />

<script lang="ts">
	import type { LiveMetaArmyStats } from '#models/Army.svelte.ts';
	import { formatCompactNumber, formatShare } from '#shared/format.ts';
	import Stars from './Stars.svelte';

	type Props = { stats: LiveMetaArmyStats; width: number };
	const { stats, width }: Props = $props();

	const PADDING = 22;
	const TILE_GAP = 10;

	const rate = $derived(stats.threeStars / stats.battles);
	const average = $derived(stats.townHallThreeStarRate);
	const difference = $derived(average === null ? null : Math.round(rate * 100) - Math.round(average * 100));
	const tiles = [
		{ label: 'Battles', value: formatCompactNumber(stats.battles) },
		{ label: 'Players', value: formatCompactNumber(stats.players) },
		{ label: 'Usage', value: stats.usage === null ? '-' : formatShare(stats.usage) },
		{ label: 'Destruction', value: `${Math.round(stats.avgDestruction)}%` },
	];
	// Two per row
	const tileWidth = $derived((width - PADDING * 2 - 4 - TILE_GAP) / 2);
</script>

<div class="panel stats" style:width="{width}px" style:padding="{PADDING}px">
	<div class="rate">
		<div class="headline">
			<Stars />
			<div class="percent clash">{Math.round(rate * 100)}%</div>
		</div>
		<div class="caption">{stats.legendLeague ? '3-star rate · Legend League' : '3-star rate'}</div>
		{#if average !== null && difference !== null}
			<div class="average">
				<div class="muted">TH{stats.townHall} average</div>
				<div class="value">
					<div>{Math.round(average * 100)}%</div>
					{#if difference !== 0}
						<div class="difference" class:above={difference > 0}>{difference > 0 ? '+' : '-'}{Math.abs(difference)}</div>
					{/if}
				</div>
			</div>
		{/if}
	</div>
	<div class="tiles" style:gap="{TILE_GAP}px">
		{#each tiles as tile (tile.label)}
			<div class="tile" style:width="{tileWidth}px">
				<div class="value">{tile.value}</div>
				<div class="label">{tile.label}</div>
			</div>
		{/each}
	</div>
</div>

<style>
	.stats {
		display: flex;
		flex-direction: column;
		justify-content: space-between;
		gap: 18px;
		flex-shrink: 0;

		& .caption,
		& .label {
			font-weight: 700;
			color: var(--grey-400);
			text-transform: uppercase;
		}

		& .rate {
			display: flex;
			flex-direction: column;
			gap: 4px;

			& .headline {
				display: flex;
				align-items: center;
				gap: 12px;

				& .percent {
					font-size: 56px;
					line-height: 1;
				}
			}

			& .caption {
				font-size: 16px;
			}

			& .average {
				display: flex;
				align-items: baseline;
				justify-content: space-between;
				gap: 12px;
				margin-top: 2px;
				font-size: 18px;

				& .muted {
					color: var(--grey-300);
				}

				& .value {
					display: flex;
					align-items: baseline;
					gap: 6px;
					color: var(--grey-100);
					font-weight: 700;

					& .difference {
						color: var(--grey-400);
						font-size: 0.875em;

						&.above {
							color: hsl(48, 95%, 62%);
						}
					}
				}
			}
		}

		& .tiles {
			display: flex;
			flex-wrap: wrap;

			& .tile {
				display: flex;
				flex-direction: column;
				padding: 8px 12px;
				border-radius: 8px;
				background-color: hsla(0, 0%, 100%, 0.06);

				& .value {
					font-family: Clash;
					font-size: 26px;
				}

				& .label {
					font-size: 13px;
				}
			}
		}
	}
</style>

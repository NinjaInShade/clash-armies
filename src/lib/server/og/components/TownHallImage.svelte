<svelte:options css="injected" />

<script lang="ts">
	import type { ArmyModel, LiveMetaListingStats } from '#models/Army.svelte.ts';
	import { formatNumber } from '#shared/format.ts';
	import { hasImage, imageSrc } from '../assets.ts';
	import { campUnits, capped } from '../utils.ts';
	import Frame, { CONTENT_WIDTH } from './Frame.svelte';
	import MoreCount from './MoreCount.svelte';
	import Stars from './Stars.svelte';
	import UnitDisplay from './UnitDisplay.svelte';

	type Props = {
		townHall: number;
		/** The town hall's best listed armies, best first */
		armies: { model: ArmyModel; stats: LiveMetaListingStats }[];
	};
	const { townHall, armies }: Props = $props();

	const ROW_PADDING_X = 24;
	const ROW_PADDING_Y = 13;
	const ROW_GAP = 16;
	const RANK_WIDTH = 60;
	const STATS_WIDTH = 220;
	const CARD_SIZE = 56;
	const CARD_GAP = 6;
	const UNITS_WIDTH = CONTENT_WIDTH - ROW_PADDING_X * 2 - RANK_WIDTH - STATS_WIDTH - ROW_GAP * 2;
	const CARDS_PER_ROW = Math.floor((UNITS_WIDTH + CARD_GAP) / (CARD_SIZE + CARD_GAP));
</script>

{#snippet row(model: ArmyModel, stats: LiveMetaListingStats)}
	{@const units = campUnits(model.units)}
	{@const { shown, more } = capped(units, CARDS_PER_ROW)}

	<div class="panel row" style:padding="{ROW_PADDING_Y}px {ROW_PADDING_X}px" style:gap="{ROW_GAP}px">
		<div class="rank clash" style:width="{RANK_WIDTH}px">#{stats.rank}</div>
		<div class="army" style:width="{UNITS_WIDTH}px">
			<div class="name" style:max-width="{UNITS_WIDTH}px">{model.name ?? ''}</div>
			<div class="units" style:gap="{CARD_GAP}px">
				{#each shown as unit (unit.info.name)}
					<UnitDisplay unit={unit.info} size={CARD_SIZE} amount={unit.amount} />
				{/each}
				{#if more}
					<MoreCount count={more} size={CARD_SIZE} />
				{/if}
			</div>
		</div>
		<div class="stats" style:width="{STATS_WIDTH}px">
			<div class="rate">
				<Stars size={20} />
				<div class="percent clash">{Math.round(stats.threeStarRate * 100)}%</div>
			</div>
			<div class="battles">{formatNumber(stats.battles)} battles</div>
		</div>
	</div>
{/snippet}

<Frame>
	<div class="meta">
		<div class="header">
			{#if hasImage('townHalls', String(townHall))}
				<img src={imageSrc('townHalls', String(townHall))} width="100" height="100" alt="" />
			{/if}
			<div class="heading">
				<div class="title clash">
					<div>TH{townHall}</div>
					<div class="primary">Meta</div>
				</div>
				<div class="description">Armies top players win with right now, updated hourly.</div>
			</div>
		</div>
		<div class="rows">
			{#each armies as army (army.model.id)}
				{@render row(army.model, army.stats)}
			{/each}
		</div>
	</div>
</Frame>

<style>
	.meta {
		display: flex;
		flex-direction: column;
		flex: 1;
		gap: 20px;

		& .header {
			display: flex;
			align-items: center;
			gap: 20px;

			& .heading {
				display: flex;
				flex-direction: column;

				& .title {
					display: flex;
					gap: 14px;
					font-size: 52px;

					& .primary {
						color: var(--primary-400);
					}
				}

				& .description {
					color: var(--grey-300);
					font-size: 24px;
				}
			}
		}

		& .rows {
			display: flex;
			flex-direction: column;
			gap: 10px;

			& .row {
				display: flex;
				align-items: center;

				/* Optical alignment */
				& .rank {
					position: relative;
					top: 0.075em;
					color: var(--primary-400);
					font-size: 40px;
				}

				& .army {
					display: flex;
					flex-direction: column;
					gap: 6px;

					& .name {
						font-family: Clash;
						font-size: 24px;
						white-space: nowrap;
						overflow: hidden;
						text-overflow: ellipsis;
					}

					& .units {
						display: flex;
					}
				}

				/* Optical alignment */
				& .stats {
					position: relative;
					top: 3px;
					display: flex;
					flex-direction: column;
					align-items: flex-end;
					margin-left: auto;

					& .rate {
						display: flex;
						align-items: center;
						gap: 10px;

						& .percent {
							font-size: 40px;
						}
					}

					& .battles {
						color: var(--grey-400);
						font-size: 18px;
						font-weight: 700;
					}
				}
			}
		}
	}
</style>

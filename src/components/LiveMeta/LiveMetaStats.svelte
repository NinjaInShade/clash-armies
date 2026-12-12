<script lang="ts">
	import InfoTip from '#components/InfoTooltip.svelte';
	import Sparkline from '#components/Sparkline.svelte';
	import type { LiveMetaArmyStats } from '#models/Army.svelte.ts';
	import { formatNumber, formatPercent, formatShare, formatTimespan } from '#shared/format.ts';
	import { SECOND } from '#shared/utils.ts';
	import ThreeStarRate from './ThreeStarRate.svelte';

	type Props = { stats: LiveMetaArmyStats };
	const { stats }: Props = $props();

	const threeStarRate = $derived(stats.battles ? stats.threeStars / stats.battles : 0);
	const townHallRate = $derived(stats.townHallThreeStarRate);
	const aboveTownHall = $derived(townHallRate === null ? null : Math.round(threeStarRate * 100) - Math.round(townHallRate * 100));

	const againstHigher = $derived(stats.battles - stats.sameTownHall.battles);
	const showSameTownHall = $derived(againstHigher > 0 && stats.sameTownHall.battles >= stats.minStatBattles);
</script>

<div class="live-meta-stats">
	{#if stats.battles === 0}
		<!-- e.g. retired a while ago -->
		<p class="note">No ranked battles in the last {stats.windowDays} days, so there are no stats to show.</p>
	{:else}
		<div class="headline">
			<ThreeStarRate
				rate={threeStarRate}
				average={townHallRate ?? undefined}
				label={stats.legendLeague ? '3-star rate in Legend League' : '3-star rate'}
				--star-size="22px"
				--value-size="36px"
				--meter-height="6px"
			/>
			<dl class="context">
				{#if townHallRate !== null && aboveTownHall !== null}
					<div>
						<dt>TH{stats.townHall} average</dt>
						<dd>
							{Math.round(townHallRate * 100)}%
							{#if aboveTownHall !== 0}
								<span class="difference" class:above={aboveTownHall > 0}>{aboveTownHall > 0 ? '+' : '-'}{Math.abs(aboveTownHall)}</span>
							{/if}
						</dd>
					</div>
				{/if}
				{#if showSameTownHall}
					<div title="{formatNumber(againstHigher)} of its battles are against higher town halls, which are harder to 3-star">
						<dt>Against TH{stats.townHall} bases</dt>
						<dd>{formatPercent(stats.sameTownHall.threeStars, stats.sameTownHall.battles)}</dd>
					</div>
				{/if}
			</dl>
		</div>

		<div class="side">
			<div class="panels">
				<dl class="tiles">
					<div>
						<dd>{Math.round(stats.avgDestruction)}%</dd>
						<dt>Avg destruction</dt>
					</div>
					<div>
						<dd>{stats.avgStars.toFixed(2)}</dd>
						<dt>Avg stars</dt>
					</div>
					<div>
						<dd>{formatTimespan(stats.avgDurationSec * SECOND)}</dd>
						<dt>Avg attack</dt>
					</div>
					{#if stats.usage !== null}
						<div>
							<dd>{formatShare(stats.usage)}</dd>
							<dt>
								Usage
								<InfoTip label="About usage">
									How often top players use this army - its share of all TH{stats.townHall} attacks seen from them in the last
									{stats.windowDays} days. For example, 20% means 1 in 5 of those attacks used it.
								</InfoTip>
							</dt>
						</div>
					{/if}
					<div>
						<dd>{formatNumber(stats.battles)}</dd>
						<dt>Battles</dt>
					</div>
					<div>
						<dd>{formatNumber(stats.players)}</dd>
						<dt>Players</dt>
					</div>
				</dl>

				<!-- Without enough days to draw a line (e.g. a town hall battles have only just been collected for), the tile would be empty -->
				{#if stats.dailyUsage.length > 1}
					<div class="activity">
						<Sparkline
							values={stats.dailyUsage}
							label="Usage, last {stats.dailyUsage.length} days"
							--sparkline-min-height="44px"
							--sparkline-max-height="72px"
						/>
					</div>
				{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	/* NOTE: OG images have their own copy of these styles (see `#server/og/components/BattleStats.svelte`), so consider updating them too */
	.live-meta-stats {
		--divider: 1px dashed var(--grey-500);

		display: grid;
		grid-template-columns: minmax(220px, 280px) minmax(0, 1fr);
		gap: 14px 24px;
		margin-top: 20px;

		@media (max-width: 860px) {
			grid-template-columns: minmax(0, 1fr);
		}

		@media (max-width: 550px) {
			margin-top: 8px;
		}
	}

	.headline {
		display: flex;
		flex-flow: column nowrap;
		gap: 14px;
		padding-right: 24px;
		border-right: var(--divider);

		& :global(.three-star-rate) {
			max-width: 320px;
		}

		@media (max-width: 860px) {
			padding: 0 0 14px 0;
			border-right: none;
			border-bottom: var(--divider);
		}
	}

	.context {
		display: flex;
		flex-flow: column nowrap;
		gap: 6px;

		& div {
			display: flex;
			align-items: baseline;
			justify-content: space-between;
			gap: 12px;
		}

		& dt {
			color: var(--grey-400);
			font-size: var(--fs-sm);
			line-height: var(--fs-sm-lh);
		}

		& dd {
			display: flex;
			align-items: baseline;
			gap: 6px;
			color: var(--grey-100);
			font-weight: 700;
		}

		& .difference {
			color: var(--grey-400);
			font-size: var(--fs-sm);
			font-weight: 600;

			&.above {
				color: hsl(48, 95%, 62%);
			}
		}
	}

	.side {
		container-type: inline-size;
		min-width: 0;
	}

	.panels {
		display: flex;
		align-items: stretch;
		height: 100%;
		gap: 8px;

		@container (max-width: 680px) {
			flex-flow: column nowrap;
		}
	}

	.tiles {
		flex: 1 1 0;
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 8px;

		@container (max-width: 430px) {
			grid-template-columns: repeat(2, minmax(0, 1fr));

			& div:last-child:nth-child(odd) {
				grid-column: span 2;
			}
		}

		& div {
			display: flex;
			flex-flow: column nowrap;
			gap: 4px;
			min-width: 0;
			padding: 10px 12px;
			border-radius: 6px;
			background-color: var(--grey-850);
			border: 1px dashed var(--grey-550);
		}

		& dd {
			font-family: 'Clash';
			font-size: var(--h3);
			line-height: var(--h3-lh);
			color: var(--grey-100);
		}

		& dt {
			color: var(--grey-450);
			font-size: 11px;
			line-height: 13px;
			font-weight: 600;
			text-transform: uppercase;
			letter-spacing: 0.03em;
		}
	}

	.activity {
		flex: 0 0 260px;
		display: flex;
		flex-flow: column nowrap;
		justify-content: flex-end;
		min-width: 0;
		padding: 10px 12px;
		border-radius: 6px;
		background-color: var(--grey-850);
		border: 1px dashed var(--grey-550);

		& :global(.sparkline) {
			flex: 1 1 auto;
		}

		@container (max-width: 680px) {
			flex: none;
			width: min(100%, 344px);
		}
	}

	.note {
		color: var(--grey-400);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
	}
</style>

<svelte:options css="injected" />

<script lang="ts">
	import { formatCompactNumber } from '#shared/format.ts';
	import { imageSrc } from '../assets.ts';
	import { OG_HEIGHT, OG_WIDTH } from '../render.ts';
	import LavaBackground from './LavaBackground.svelte';

	type Props = { battlesThisWeek: number; trackedPlayers: number };
	const { battlesThisWeek, trackedPlayers }: Props = $props();
</script>

{#snippet pill(icon: string, iconWidth: number, iconHeight: number, value: string, label: string)}
	<div class="panel pill">
		<img src={icon} width={iconWidth} height={iconHeight} alt="" />
		<div class="pill-text">
			<div class="primary">{value}</div>
			<div>{label}</div>
		</div>
	</div>
{/snippet}

<div class="site" style:width="{OG_WIDTH}px" style:height="{OG_HEIGHT}px">
	<LavaBackground />
	<div class="content">
		<div class="logo clash">
			<img src={imageSrc('ui', 'swords')} width="101" height="85" alt="" />
			<div class="name">
				<div>Clash</div>
				<div class="primary">Armies</div>
			</div>
		</div>
		<div class="description">
			<div>Find, create and share the best armies in the game.</div>
			<div>Ranked every hour from real battles.</div>
		</div>
		<div class="pills">
			{@render pill(imageSrc('ui', 'legends'), 37, 38, formatCompactNumber(battlesThisWeek), 'battles / week')}
			{@render pill(imageSrc('ui', 'star'), 35, 35, formatCompactNumber(trackedPlayers), 'players')}
			{@render pill(imageSrc('ui', 'clock'), 33, 38, 'Hourly', 'rankings')}
		</div>
	</div>
	<div class="domain">clasharmies.com</div>
</div>

<style>
	.site {
		position: relative;
		display: flex;
		flex-direction: column;
		background-color: var(--grey-600);

		& .content {
			position: relative;
			display: flex;
			flex-direction: column;
			align-items: flex-start;
			justify-content: center;
			gap: 26px;
			flex: 1;
			padding: 0 80px 30px;

			& .primary {
				color: var(--primary-400);
			}

			& .logo {
				display: flex;
				align-items: center;
				gap: 18px;
				font-size: 86px;

				/* Optical alignment */
				& img {
					position: relative;
					bottom: 0.075em;
				}

				/* One word */
				& .name {
					display: flex;
				}
			}

			& .description {
				display: flex;
				flex-direction: column;
				color: var(--grey-300);
				font-size: 30px;
				line-height: 1.4;
			}

			& .pills {
				display: flex;
				gap: 15px;
				margin-top: 20px;

				& .pill {
					display: flex;
					align-items: center;
					gap: 13px;
					padding: 11px 24px 11px 15px;
					border-radius: 999px;
					font-size: 24px;

					& .pill-text {
						display: flex;
						gap: 8px;

						& .primary {
							font-weight: 700;
						}
					}
				}
			}
		}

		& .domain {
			position: absolute;
			bottom: 30px;
			left: 80px;
			color: var(--grey-400);
			font-size: 24px;
			font-weight: 700;
		}
	}
</style>

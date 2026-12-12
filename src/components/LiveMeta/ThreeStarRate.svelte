<script lang="ts">
	import type { Snippet } from 'svelte';
	import ImgStar from '#assets/ui/bb-star.webp';

	type Props = {
		/** 0 to 1 */
		rate: number;
		/** What the rate is compared against (0 to 1), marked on the meter (e.g. its town hall's rate) */
		average?: number;
		/**
		 * Shown under the meter.
		 *
		 * @default "3-star rate"
		 */
		label?: string;
		/** Shown at the end of the label's row, e.g. a related rate */
		aside?: Snippet;
	};
	const { rate, average, label = '3-star rate', aside }: Props = $props();

	const percent = $derived(Math.round(rate * 100));
</script>

<div class="three-star-rate">
	<div class="value">
		<span class="stars" aria-hidden="true">
			<img src={ImgStar} alt="" />
			<img src={ImgStar} alt="" />
			<img src={ImgStar} alt="" />
		</span>
		<strong>{percent}%</strong>
	</div>
	<div class="meter" aria-hidden="true">
		<div class="track">
			<div style:width="{percent}%"></div>
		</div>
		{#if average !== undefined}
			<span class="average" style:left="{Math.round(average * 100)}%"></span>
		{/if}
	</div>
	<div class="caption">
		<small>{label}</small>
		{@render aside?.()}
	</div>
</div>

<style>
	/* NOTE: OG images have their own copy of these styles (see `#server/og/components/Stars.svelte`), so consider updating them too */
	.three-star-rate {
		--_star-size: var(--star-size, 16px);
		--_value-size: var(--value-size, 22px);

		display: flex;
		flex-flow: column nowrap;
		align-items: flex-start;
		gap: 2px;

		& .value {
			display: flex;
			align-items: center;
			gap: 8px;
		}

		& .stars {
			display: flex;
			align-items: flex-end;

			& img {
				display: block;
				width: var(--_star-size);
				height: var(--_star-size);
			}

			& img:nth-child(2) {
				width: calc(var(--_star-size) * 1.25);
				height: calc(var(--_star-size) * 1.25);
				margin-bottom: calc(var(--_star-size) * 0.25);
			}
		}

		& strong {
			font-family: 'Clash';
			font-weight: 700;
			font-size: var(--_value-size);
			line-height: 1;
			color: var(--grey-100);
			text-shadow: var(--txt-shadow);
		}

		& .meter {
			position: relative;
			width: 100%;
			min-width: calc(var(--_value-size) * 4);
			margin: 4px 0 2px 0;

			& .track {
				height: var(--meter-height, 4px);
				border-radius: 99px;
				background-color: var(--grey-600);
				overflow: hidden;

				& div {
					height: 100%;
					border-radius: inherit;
					background: linear-gradient(90deg, hsl(40, 85%, 45%), hsl(48, 95%, 62%));
				}
			}

			& .average {
				position: absolute;
				top: -3px;
				bottom: -3px;
				width: 2px;
				margin-left: -1px;
				border-radius: 1px;
				background-color: var(--grey-100);
				box-shadow: 0 0 0 1px var(--grey-850);
			}
		}

		& .caption {
			display: flex;
			align-items: baseline;
			justify-content: space-between;
			gap: 8px;
			align-self: stretch;
		}

		& small {
			color: var(--grey-400);
			font-size: 12px;
			line-height: 14px;
			font-weight: 600;
			text-transform: uppercase;
			letter-spacing: 0.03em;
			white-space: nowrap;
		}
	}
</style>

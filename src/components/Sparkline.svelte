<script lang="ts">
	type Props = {
		/** Oldest first, needs at least 2 to draw a line */
		values: number[];
		/** Shown under the line */
		label?: string;
	};
	const { values, label }: Props = $props();

	const SIZE = 100;

	const gradientId = $props.id();
	const points = $derived.by(() => {
		if (values.length < 2) {
			return null;
		}
		// The line fills the height whatever the values' scale (e.g. counts, or shares from 0 to 1)
		const max = Math.max(...values) || 1;
		return values
			.map((value, i) => {
				const x = ((i / (values.length - 1)) * SIZE).toFixed(2);
				const y = (SIZE - (value / max) * SIZE).toFixed(2);
				return `${x},${y}`;
			})
			.join(' ');
	});
</script>

{#if points}
	<figure class="sparkline">
		<svg viewBox="0 0 {SIZE} {SIZE}" preserveAspectRatio="none" aria-hidden="true">
			<defs>
				<linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
					<stop offset="0%" stop-color="var(--primary-400)" stop-opacity="0.35" />
					<stop offset="100%" stop-color="var(--primary-400)" stop-opacity="0" />
				</linearGradient>
			</defs>
			<polygon points="0,{SIZE} {points} {SIZE},{SIZE}" fill="url(#{gradientId})" />
			<polyline
				{points}
				fill="none"
				stroke="var(--primary-400)"
				stroke-width="1.75"
				stroke-linejoin="round"
				stroke-linecap="round"
				vector-effect="non-scaling-stroke"
			/>
		</svg>
		{#if label}
			<figcaption>{label}</figcaption>
		{/if}
	</figure>
{/if}

<style>
	.sparkline {
		display: flex;
		flex-flow: column nowrap;
		justify-content: flex-end;
		gap: 6px;

		& svg {
			flex: 1 1 0;
			width: var(--sparkline-width, 100%);
			max-width: 100%;
			min-height: var(--sparkline-min-height, 32px);
			max-height: var(--sparkline-max-height, 32px);
			/* So the stroke isn't cut off at the top */
			overflow: visible;
		}

		& figcaption {
			color: var(--grey-450);
			font-size: 11px;
			line-height: 13px;
			font-weight: 600;
			text-transform: uppercase;
			letter-spacing: 0.03em;
		}
	}
</style>

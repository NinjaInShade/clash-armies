<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		title: string;
		value: string | number;
		detail?: string;
		/** The icon (an `<svg>`) */
		children: Snippet;
	};
	const { title, value, detail, children }: Props = $props();
</script>

<div class="stats-card">
	{@render children()}
	<h3>{title}</h3>
	<b>{value}</b>
	{#if detail}
		<small class="body detail">{detail}</small>
	{/if}
</div>

<style>
	.stats-card {
		display: flex;
		flex-flow: column nowrap;
		justify-content: center;
		align-items: center;
		position: relative;
		overflow: hidden;
		background-color: var(--grey-900);
		border-radius: 8px;
		padding: 1em;
		width: 100%;

		& :global(svg) {
			color: var(--grey-400);
			width: 2.5em;
			height: 2.5em;
		}

		& h3 {
			color: var(--grey-400);
			text-transform: uppercase;
			margin: 0.25em 0;
			text-align: center;
			font-weight: 400;
		}

		& b {
			display: block;
			text-align: center;
			font-size: var(--fs-md);
			line-height: var(--fs-md-lh);
			color: var(--grey-100);
		}

		& .detail {
			margin-top: 0.25em;
			text-align: center;
			color: var(--grey-400);
		}
	}
</style>

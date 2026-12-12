<svelte:options css="injected" />

<script lang="ts">
	type Props = {
		/** How many more there are (see `capped`) */
		count: number;
		size: number;
	};
	const { count, size }: Props = $props();
</script>

<!-- In the last slot of cards that don't all fit -->
<div class="more" style:width="{size}px" style:height="{size}px" style:font-size="{Math.round((size * 5) / 14)}px">+{count}</div>

<style>
	.more {
		display: flex;
		flex-shrink: 0;
		align-items: center;
		justify-content: center;
		border-radius: 7px;
		background-color: hsla(0, 0%, 100%, 0.08);
		font-family: Clash;
		color: var(--grey-300);
		/* Optical alignment */
		padding-top: 0.15em;
	}
</style>

<svelte:options css="injected" />

<script lang="ts">
	import { imageSrc } from '../assets.ts';
	import { OG_HEIGHT, OG_WIDTH } from '../render.ts';
</script>

<div class="lava" style:width="{OG_WIDTH}px" style:height="{OG_HEIGHT}px" style:--lava={`url("${imageSrc('ui', 'lava')}")`}></div>

<style>
	.lava {
		--fade-l: 20%;
		position: absolute;
		top: 0;
		left: 0;
		background:
			linear-gradient(90deg, var(--grey-600) 30%, hsl(0 0% var(--fade-l) / 0.85) 60%, hsl(0 0% var(--fade-l) / 0.6)),
			linear-gradient(0deg, var(--grey-600) 0%, transparent 40%),
			var(--lava) right 55% / cover no-repeat;
	}
</style>

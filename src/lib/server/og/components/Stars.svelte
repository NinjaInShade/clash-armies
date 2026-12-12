<svelte:options css="injected" />

<script lang="ts">
	import { imageSrc } from '../assets.ts';

	type Props = { size?: number };
	const { size = 26 }: Props = $props();

	const src = imageSrc('ui', 'star');
</script>

<div class="stars">
	<img {src} width={size} height={size} alt="" />
	<img {src} width={size} height={size} style:margin-bottom="{Math.round(size / 4)}px" alt="" />
	<img {src} width={size} height={size} alt="" />
</div>

<style>
	.stars {
		display: flex;
		align-items: flex-end;
		gap: 2px;
	}
</style>

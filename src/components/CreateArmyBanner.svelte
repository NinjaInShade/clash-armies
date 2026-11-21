<script lang="ts">
	import ImgSpace from '#assets/ui/bg-space.webp';
	import ImgHammerAndSaw from '#assets/ui/hammer-and-saw.webp';
	import ImgArcherQueen from '#assets/ui/hero-archer-queen.webp';
	import ArtBanner from '#components/ArtBanner.svelte';
	import Button from '#components/Button.svelte';
</script>

<ArtBanner
	title="Got an army?"
	icon={{ src: ImgHammerAndSaw, width: 193, height: 173 }}
	art={{ src: ImgArcherQueen, width: 709, height: 820 }}
	background={ImgSpace}
	description="Build and share it with the community"
>
	<Button asLink href="/army-builder">Create army</Button>
</ArtBanner>

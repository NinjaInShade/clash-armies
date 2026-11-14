<script lang="ts">
	import ImgLava from '#assets/ui/bg-lava.webp';
	import ImgWarden from '#assets/ui/league-warden.webp';
	import ImgSignpost from '#assets/ui/signpost.webp';
	import ArtBanner from '#components/ArtBanner.svelte';
	import Button from '#components/Button.svelte';

	type Props = {
		/** The community armies page matching the listing, e.g. "/armies/town-hall-18" */
		communityHref: string;
	};
	const { communityHref }: Props = $props();
</script>

<ArtBanner
	title="No more armies"
	icon={{ src: ImgSignpost, width: 88, height: 131 }}
	art={{ src: ImgWarden, width: 932, height: 1202 }}
	background={ImgLava}
	description="We only list armies enough top players are winning with, so the weak ones don't make it here."
	--art-width="190px"
	--art-bottom="-70px"
>
	<Button asLink href={communityHref}>Community armies</Button>
</ArtBanner>

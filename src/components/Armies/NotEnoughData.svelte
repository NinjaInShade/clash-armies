<script lang="ts">
	import ImgPekka from '#assets/ui/pekka.webp';

	type Props = {
		description: string;
	};
	const { description }: Props = $props();
</script>

<div class="not-enough-data">
	<img src={ImgPekka} alt="PEKKA" />
	<h2>Not enough data yet warrior!</h2>
	<p>{description}</p>
</div>

<style>
	.not-enough-data {
		display: flex;
		justify-content: center;
		align-items: center;
		flex-flow: column nowrap;
		background-color: var(--grey-800);
		border-radius: 8px;
		padding: 2em 1em;
		text-align: center;

		& h2 {
			max-width: 450px;
			font-size: var(--h2);
			line-height: var(--h2-lh);
			font-weight: 400;
			margin: 1em 0 0.5em 0;
		}

		& p {
			max-width: 450px;
			color: var(--grey-400);
		}

		& img {
			max-width: 550px;
			width: 100%;
		}
	}
</style>

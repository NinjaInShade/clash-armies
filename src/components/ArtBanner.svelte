<script lang="ts">
	import type { Snippet } from 'svelte';

	type Image = { src: string; width: number; height: number };

	type Props = {
		title: string;
		/** Shown beside the title */
		icon: Image;
		/** Shown large on the right */
		art: Image;
		/** Background image */
		background: string;
		description: string;
		/** Under the description, e.g. a button */
		children?: Snippet;
	};
	const { title, icon, art, background, description, children }: Props = $props();
</script>

<aside class="art-banner" style="--background: url('{background}')">
	<div class="copy">
		<h2>
			<img src={icon.src} alt="" width={icon.width} height={icon.height} />
			{title}
		</h2>
		<p class="description">{description}</p>
		{@render children?.()}
	</div>
	<img class="art" src={art.src} alt="" width={art.width} height={art.height} loading="lazy" />
</aside>

<style>
	.art-banner {
		position: relative;
		display: flex;
		align-items: center;
		min-height: 200px;
		padding: 32px 40px;
		border-radius: 8px;
		overflow: hidden;
		background:
			linear-gradient(90deg, hsl(0 0% 9% / 0.95) 30%, hsl(0 0% 9% / 0.65) 65%, hsl(0 0% 9% / 0.3)),
			var(--background) center / cover no-repeat;
	}

	.copy {
		position: relative;
		z-index: 1;
		display: flex;
		flex-flow: column nowrap;
		align-items: flex-start;
	}

	h2 {
		display: flex;
		align-items: center;
		gap: 12px;
		font-size: var(--h2-lg);
		line-height: var(--h2-lg-lh);

		& img {
			flex-shrink: 0;
			width: auto;
			height: calc(var(--h2-lg) * 1.1);
			filter: drop-shadow(0 3px 6px hsl(0 0% 0% / 0.4));
		}
	}

	.description {
		max-width: 420px;
		margin: 4px 0 18px 0;
		color: var(--grey-100);
	}

	.art {
		position: absolute;
		right: var(--art-right, 48px);
		bottom: var(--art-bottom, -80px);
		width: var(--art-width, 220px);
		height: auto;
		filter: drop-shadow(0 16px 30px hsl(0 0% 0% / 0.6));
	}

	@media (max-width: 975px) {
		.art {
			right: -20px;
			opacity: 0.35;
		}
	}

	@media (max-width: 500px) {
		.art-banner {
			padding: 24px 20px;
		}
	}
</style>

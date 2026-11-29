<script lang="ts">
	import IconYoutube from '#assets/icons/youtube-coloured.png';
	import type { ArmyModel } from '#models/Army.svelte.ts';
	import { formatCount, pluralize } from '#shared/format.ts';

	type Props = {
		model: ArmyModel;
	};
	const { model }: Props = $props();

	/** Counts above this show as e.g. "10+", since past that the exact number doesn't help much */
	const MAX_SHOWN = 10;

	const count = $derived(model.videoGuides > MAX_SHOWN ? `${MAX_SHOWN}+` : String(model.videoGuides));
	const noun = $derived(pluralize(model.videoGuides, 'guide'));
</script>

{#if model.videoGuides}
	<a
		class="video-guides-count"
		href="/armies/{model.id}#video-guides"
		title="{formatCount(model.videoGuides, 'YouTube video')} with an army like this one"
		aria-label="{count} {noun}"
	>
		<img src={IconYoutube} alt="" />
		<span>{count}<span class="noun">{` ${noun}`}</span></span>
	</a>
{/if}

<style>
	.video-guides-count {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		color: var(--grey-300);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm);
		font-weight: 600;
		white-space: nowrap;

		& img {
			height: 14px;
			width: auto;
		}

		&:hover {
			color: var(--grey-100);
			text-decoration: underline;
		}

		/* Just the icon and number on phones, so card footers fit on one row */
		@media (max-width: 480px) {
			& .noun {
				display: none;
			}
		}
	}
</style>

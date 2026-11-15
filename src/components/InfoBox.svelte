<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import ClampedText from './ClampedText.svelte';

	type Props = HTMLAttributes<HTMLDivElement> & {
		children: Snippet;
		/**
		 * Lines shown before the rest is hidden behind a "Read more" button.
		 *
		 * NOTE: the button only shows when the content actually overflows.
		 */
		lines?: number;
	};
	let { children, lines, class: _class, ...rest }: Props = $props();
</script>

<div class="info-box {_class ?? ''}" {...rest}>
	<svg width="18" height="18" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
		<circle cx="10" cy="10" r="9" stroke="currentColor" stroke-width="2" />
		<path d="M10 9V14.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
		<circle cx="10" cy="5.75" r="1.25" fill="currentColor" />
	</svg>
	<div class="content">
		{#if lines}
			<ClampedText {lines}>{@render children()}</ClampedText>
		{:else}
			<p>{@render children()}</p>
		{/if}
	</div>
</div>

<style>
	.info-box {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 12px 16px;
		background-color: var(--grey-850);
		border-left: 3px solid var(--primary-500);
		border-radius: 0 6px 6px 0;

		& svg {
			flex-shrink: 0;
			margin-top: 2px;
			color: var(--primary-400);
		}
	}

	.content {
		flex: 1 0 0px;
		min-width: 0;
		color: var(--grey-300);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
	}
</style>

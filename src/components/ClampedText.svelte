<script lang="ts">
	import type { Snippet } from 'svelte';

	type Props = {
		children: Snippet;
		/**
		 * Lines shown before the rest is hidden behind a "Read more" button.
		 *
		 * NOTE: the button only shows when the content actually overflows.
		 */
		lines: number;
	};
	const { children, lines }: Props = $props();

	let body = $state<HTMLParagraphElement>();
	let expanded = $state(false);
	let overflowing = $state(false);

	$effect(() => {
		if (!body) {
			return;
		}
		const el = body;
		const measure = () => {
			// Once expanded nothing is clamped, so there's nothing to measure (the button stays to collapse it again)
			if (!expanded) {
				overflowing = el.scrollHeight > el.clientHeight;
			}
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => observer.disconnect();
	});
</script>

{#snippet toggle()}
	<button class="toggle" type="button" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
		{expanded ? 'Show less' : 'Read more'}
	</button>
{/snippet}

<div class="clamped-text">
	<p class:clamped={!expanded} class:overflowing style:--lines={lines} bind:this={body}>
		<!-- Floated right and pushed down to the last line, so it sits at the end of the clamped text -->
		{#if overflowing && !expanded}
			{@render toggle()}
		{/if}
		{@render children()}
		{#if expanded}
			{@render toggle()}
		{/if}
	</p>
</div>

<style>
	.clamped-text {
		display: flex;
	}

	p {
		flex: 1 0 0px;
		min-width: 0;
	}

	.clamped {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: var(--lines);
		line-clamp: var(--lines);
		overflow: hidden;

		&.overflowing::before {
			content: '';
			float: right;
			height: calc(100% - 1lh);
		}

		& .toggle {
			float: right;
			clear: both;
		}
	}

	.toggle {
		margin-left: 0.5em;
		color: var(--primary-400);
		font-size: inherit;
		line-height: inherit;
		font-weight: 600;
		cursor: pointer;

		&:hover {
			color: var(--primary-300);
		}
	}
</style>

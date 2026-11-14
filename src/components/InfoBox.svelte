<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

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

	let body = $state<HTMLParagraphElement>();
	let expanded = $state(false);
	let overflowing = $state(false);

	$effect(() => {
		if (!lines || !body) {
			return;
		}
		const el = body;
		const observer = new ResizeObserver(() => {
			// Once expanded nothing is clamped, so there's nothing to measure (the button stays to collapse it again)
			if (!expanded) {
				overflowing = el.scrollHeight > el.clientHeight;
			}
		});
		observer.observe(el);
		return () => observer.disconnect();
	});
</script>

<div class="info-box {_class ?? ''}" {...rest}>
	<svg width="18" height="18" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
		<circle cx="10" cy="10" r="9" stroke="currentColor" stroke-width="2" />
		<path d="M10 9V14.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
		<circle cx="10" cy="5.75" r="1.25" fill="currentColor" />
	</svg>
	<div class="content">
		<p class="body" class:clamped={lines && !expanded} style:--lines={lines} bind:this={body}>
			{@render children()}
		</p>
		{#if overflowing}
			<button class="toggle" type="button" aria-expanded={expanded} onclick={() => (expanded = !expanded)}>
				{expanded ? 'Show less' : 'Read more'}
			</button>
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
	}

	.body {
		color: var(--grey-300);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
	}

	.body.clamped {
		display: -webkit-box;
		-webkit-box-orient: vertical;
		-webkit-line-clamp: var(--lines);
		line-clamp: var(--lines);
		overflow: hidden;
	}

	.toggle {
		margin-top: 4px;
		color: var(--primary-400);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
		font-weight: 600;
		cursor: pointer;

		&:hover {
			color: var(--primary-300);
		}
	}
</style>

<script lang="ts">
	import { arrow, autoUpdate, computePosition, flip, offset, shift, type Placement } from '@floating-ui/dom';
	import type { Snippet } from 'svelte';
	import type { Attachment } from 'svelte/attachments';

	type Props = {
		/** What it explains, for accessibility purposes, e.g. "About usage" */
		label: string;
		/** Inline style(s) applied to the icon wrapper */
		iconStyle?: string;
		/** The explanation, shown on hover, focus, or tap when on touch screens */
		children: Snippet;
	};
	const { label, iconStyle, children }: Props = $props();

	const id = $props.id();

	let open = $state(false);
	let btnRef = $state<HTMLButtonElement>();
	let tipRef = $state<HTMLElement>();
	let arrowRef = $state<HTMLElement>();
	let position = $state<{ x: number; y: number; placement: Placement; arrowX: number | null } | null>(null);

	/** How the button was last pressed */
	let pointerType = '';

	$effect(() => {
		if (!open || !btnRef || !tipRef || !arrowRef) {
			position = null;
			return;
		}
		const [btn, tip, arrowEl] = [btnRef, tipRef, arrowRef];
		return autoUpdate(btn, tip, async () => {
			const { x, y, placement, middlewareData } = await computePosition(btn, tip, {
				placement: 'top',
				strategy: 'fixed',
				middleware: [offset(8), flip(), shift({ padding: 8 }), arrow({ element: arrowEl, padding: 6 })],
			});
			position = { x, y, placement, arrowX: middlewareData.arrow?.x ?? null };
		});
	});

	const showPopover: Attachment<HTMLElement> = (node) => {
		node.showPopover();
	};

	function handleKeydown(ev: KeyboardEvent) {
		if (open && ev.key === 'Escape') {
			open = false;
		}
	}
</script>

<svelte:window onkeydown={handleKeydown} />

<button
	bind:this={btnRef}
	type="button"
	class="info-tip"
	aria-label={label}
	aria-describedby={open ? id : undefined}
	onpointerdown={(ev) => (pointerType = ev.pointerType)}
	onpointerenter={(ev) => ev.pointerType === 'mouse' && (open = true)}
	onpointerleave={(ev) => ev.pointerType === 'mouse' && (open = false)}
	onfocus={(ev) => ev.currentTarget.matches(':focus-visible') && (open = true)}
	onblur={() => (open = false)}
	onclick={() => pointerType !== 'mouse' && (open = !open)}
	style={iconStyle}
>
	<svg width="12" height="12" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
		<path
			d="M10 20C4.477 20 0 15.523 0 10C0 4.477 4.477 0 10 0C15.523 0 20 4.477 20 10C20 15.523 15.523 20 10 20ZM10 7C10.2652 7 10.5196 6.89464 10.7071 6.70711C10.8946 6.51957 11 6.26522 11 6C11 5.73478 10.8946 5.48043 10.7071 5.29289C10.5196 5.10536 10.2652 5 10 5C9.73478 5 9.48043 5.10536 9.29289 5.29289C9.10536 5.48043 9 5.73478 9 6C9 6.26522 9.10536 6.51957 9.29289 6.70711C9.48043 6.89464 9.73478 7 10 7ZM10 16C10.2449 16 10.4813 15.91 10.6644 15.7473C10.8474 15.5845 10.9643 15.3603 10.993 15.117L11 15V9C10.9997 8.74512 10.9021 8.49997 10.7272 8.31463C10.5522 8.1293 10.313 8.01776 10.0586 8.00283C9.80416 7.98789 9.55362 8.07067 9.35817 8.23426C9.16271 8.39785 9.0371 8.6299 9.007 8.883L9 9V15C9 15.2652 9.10536 15.5196 9.29289 15.7071C9.48043 15.8946 9.73478 16 10 16Z"
			fill="currentColor"
		/>
	</svg>
</button>

{#if open}
	<div
		{@attach showPopover}
		bind:this={tipRef}
		{id}
		popover="manual"
		class="tooltip"
		class:placed={position !== null}
		data-side={position?.placement.split('-')[0] ?? 'top'}
		role="tooltip"
		style:left="{position?.x ?? 0}px"
		style:top="{position?.y ?? 0}px"
	>
		{@render children()}
		<span bind:this={arrowRef} class="arrow" style:left={position?.arrowX != null ? `${position.arrowX}px` : undefined}></span>
	</div>
{/if}

<style>
	.info-tip {
		--_tooltip-icon-size: var(--tooltip-icon-size, 12px);

		display: inline-flex;
		vertical-align: middle;
		/* A bigger target than the icon, without moving it */
		padding: 3px;
		margin: -3px 0;
		background: none;
		border: none;
		color: var(--grey-450);
		cursor: help;

		&:hover,
		&:focus-visible,
		&[aria-describedby] {
			color: var(--grey-100);
		}

		& svg {
			width: var(--_tooltip-icon-size);
			height: var(--_tooltip-icon-size);
		}
	}

	.tooltip {
		--_tooltip-min-size: var(--tooltip-min-size, 260px);

		position: fixed;
		inset: auto;
		margin: 0;
		overflow: visible;
		width: max-content;
		max-width: min(var(--_tooltip-min-size), calc(100vw - 16px));
		padding: 8px 10px;
		border-radius: 6px;
		background-color: var(--grey-800);
		border: 1px solid var(--grey-550);
		box-shadow: 0 8px 20px hsla(0, 0%, 0%, 0.35);
		color: var(--grey-100);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
		font-weight: 500;
		font-family: 'Poppins', sans-serif;
		text-transform: none;
		letter-spacing: normal;
		white-space: normal;
		text-align: left;
		pointer-events: none;

		/* Hidden until placed, so it doesn't flash at the top left */
		visibility: hidden;

		&.placed {
			visibility: visible;
		}
	}

	.arrow {
		position: absolute;
		width: 10px;
		height: 10px;
		background-color: var(--grey-800);
		transform: rotate(45deg);
	}

	.tooltip[data-side='top'] .arrow {
		bottom: -6px;
		border-right: 1px solid var(--grey-550);
		border-bottom: 1px solid var(--grey-550);
	}

	.tooltip[data-side='bottom'] .arrow {
		top: -6px;
		border-left: 1px solid var(--grey-550);
		border-top: 1px solid var(--grey-550);
	}
</style>

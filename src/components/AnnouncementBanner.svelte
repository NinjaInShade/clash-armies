<script lang="ts" module>
	const URL_REGEX = /(https?:\/\/[^\s]+[^\s.,;:!?)'"])/;
</script>

<script lang="ts">
	import { fade } from 'svelte/transition';
	import { ANNOUNCEMENT_DISMISSED_COOKIE, type Announcement } from '#shared/announcement.ts';
	import { SECOND, YEAR } from '#shared/utils.ts';

	type Props = {
		announcement: Announcement;
		/** Whether visitors can hide it (until the next one) @default true */
		dismissible?: boolean;
		/** Called once it's dismissed and faded out, e.g. to show what was waiting for it */
		onDismissed?: () => void;
	};
	const { announcement, dismissible = true, onDismissed }: Props = $props();

	/** The `updatedAt` of the one dismissed, so a new one still shows */
	let dismissedAt = $state<number | null>(null);

	const visible = $derived(dismissedAt !== announcement.updatedAt);

	const parts = $derived.by(() => {
		return announcement.message.split(URL_REGEX).map((text, idx) => {
			return { text, isLink: idx % 2 === 1 };
		});
	});

	function dismiss() {
		dismissedAt = announcement.updatedAt;
		// A cookie rather than localStorage, so it's hidden on the server render (rather than flashing)
		const maxAge = YEAR / SECOND;
		document.cookie = `${ANNOUNCEMENT_DISMISSED_COOKIE}=${announcement.updatedAt}; path=/; max-age=${maxAge}; samesite=lax`;
	}
</script>

{#if visible}
	<div class="announcement theme-{announcement.theme}" role="status" out:fade={{ duration: 150 }} onoutroend={() => onDismissed?.()}>
		<div class="container">
			<div class="content">
				{#if announcement.theme === 'info'}
					<svg class="icon" width="16" height="16" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
						<path
							d="M10 20C4.477 20 0 15.523 0 10C0 4.477 4.477 0 10 0C15.523 0 20 4.477 20 10C20 15.523 15.523 20 10 20ZM10 7C10.2652 7 10.5196 6.89464 10.7071 6.70711C10.8946 6.51957 11 6.26522 11 6C11 5.73478 10.8946 5.48043 10.7071 5.29289C10.5196 5.10536 10.2652 5 10 5C9.73478 5 9.48043 5.10536 9.29289 5.29289C9.10536 5.48043 9 5.73478 9 6C9 6.26522 9.10536 6.51957 9.29289 6.70711C9.48043 6.89464 9.73478 7 10 7ZM10 16C10.2449 16 10.4813 15.91 10.6644 15.7473C10.8474 15.5845 10.9643 15.3603 10.993 15.117L11 15V9C10.9997 8.74512 10.9021 8.49997 10.7272 8.31463C10.5522 8.1293 10.313 8.01776 10.0586 8.00283C9.80416 7.98789 9.55362 8.07067 9.35817 8.23426C9.16271 8.39785 9.0371 8.6299 9.007 8.883L9 9V15C9 15.2652 9.10536 15.5196 9.29289 15.7071C9.48043 15.8946 9.73478 16 10 16Z"
							fill="currentColor"
						/>
					</svg>
				{/if}
				<p>
					{#each parts as part, idx (idx)}
						{#if part.isLink}
							<a href={part.text} target="_blank" rel="noreferrer">{part.text}</a>
						{:else}
							{part.text}
						{/if}
					{/each}
				</p>
				{#if dismissible}
					<button class="dismiss" type="button" onclick={dismiss} aria-label="Dismiss announcement">
						<svg width="14" height="14" viewBox="0 0 14 14" xmlns="http://www.w3.org/2000/svg">
							<path d="M1 1L13 13M13 1L1 13" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
						</svg>
					</button>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	.announcement {
		--accent: var(--primary-400);
		background-color: var(--grey-850);
		border-bottom: 1px solid var(--grey-550);
		padding: 12px var(--side-padding);
	}

	.content {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}

	.icon {
		flex-shrink: 0;
		color: var(--accent);
		/* Centre on the first line */
		margin-top: calc((var(--fs-sm-lh) - 16px) / 2);
	}

	p {
		flex: 1 0 0px;
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
		color: var(--grey-100);
		font-weight: 500;
		white-space: pre-line;
		overflow-wrap: anywhere;
	}

	a {
		color: var(--accent);
		text-decoration: underline;
		font-weight: 600;
	}

	a:hover {
		filter: brightness(1.15);
	}

	.dismiss {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: center;
		color: var(--grey-400);
		padding: 4px;
		border-radius: 4px;
		cursor: pointer;
	}

	.dismiss:hover {
		color: var(--grey-100);
	}
</style>

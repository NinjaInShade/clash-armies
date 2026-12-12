<script lang="ts">
	import { refreshAll, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, setContext, tick, type Snippet } from 'svelte';
	import { sineInOut } from 'svelte/easing';
	import { fade } from 'svelte/transition';
	import { createAppState } from '#client/state.svelte.ts';
	import AnnouncementBanner from '#components/AnnouncementBanner.svelte';
	import FeedbackBanner from '#components/FeedbackBanner.svelte';
	import Footer from '#components/Nav/Footer.svelte';
	import Nav from '#components/Nav/Nav.svelte';
	import Toast from '#components/Toast.svelte';
	import type { AppState, ArmyNotification } from '#types';
	import type { LayoutData } from './$types';
	import '#assets/css/base.css';
	import '#assets/css/common.css';

	type Props = {
		data: LayoutData;
		children: Snippet;
	};
	let { data, children }: Props = $props();

	let adScriptTag = $state<HTMLScriptElement | undefined>(undefined);

	onMount(async () => {
		const scrollTop = page.url.searchParams.get('scrollTop');

		if (scrollTop) {
			if (!Number.isNaN(+scrollTop)) {
				await tick();
				window.scrollTo({ left: 0, top: +scrollTop, behavior: 'instant' });
			}
			const url = new URL(page.url.href);
			url.searchParams.delete('scrollTop');
			await goto(`?${url.searchParams.toString()}`, { replace: true, reset: false });
		}

		if (adScriptTag) {
			adScriptTag.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1914457754037184';
		}
	});

	let dismissedAnnouncement = $state<number | null>(null);
	const announcement = $derived(data.announcement?.updatedAt === dismissedAnnouncement ? null : data.announcement);

	async function ackArmyNotification(notification: ArmyNotification) {
		try {
			const data = { ...notification, seen: true };
			await appState.http.post('/api/notifications', data);
		} catch {
			appState.notify({
				title: 'Failed action',
				description: 'There was a problem acknowledging this notification',
				theme: 'failure',
			});
			return;
		}

		await refreshAll();
	}

	/** Extends user to include properties AppState needs */
	function extendUser(user: LayoutData['user'], userNotifications: LayoutData['userNotifications']): AppState['user'] {
		if (!user) {
			return null;
		}

		const notifications = (userNotifications ?? []).map((notif) => {
			return {
				...notif,
				dismiss() {
					return ackArmyNotification(notif);
				},
			};
		});

		return {
			...user,
			notifications,
			hasRoles(...roles: string[]) {
				return roles.every((role) => user.roles.includes(role));
			},
		};
	}

	/**
	 * Due to first render being SSR, any state that will be overridden by localStorage onMount
	 * should start as null and consumers should show loading animations until the values are set.
	 */
	const appState = createAppState({
		gameData: getGameData(),
		user: extendUser(data.user, data.userNotifications),
	});
	setContext('app', appState);

	$effect(() => {
		// If layout data is invalidated, update app store
		appState.updateGameData(getGameData());
		appState.user = extendUser(data.user, data.userNotifications);
	});

	function getGameData() {
		const { units, townHalls, equipment, pets, heroes } = data;
		return { units, townHalls, equipment, pets, heroes };
	}

	function popModal() {
		const lastModal = appState.modals.at(-1);
		if (!lastModal) {
			return;
		}
		lastModal.props.close();
	}
</script>

<svelte:head>
	<meta property="og:site_name" content="ClashArmies" />
	<meta property="og:type" content="website" />
	<meta name="twitter:card" content="summary_large_image" />
	{#if !appState.user}
		<script async crossorigin="anonymous" bind:this={adScriptTag}></script>
	{/if}
</svelte:head>

<Nav />

{#if announcement}
	<AnnouncementBanner {announcement} onDismissed={() => (dismissedAnnouncement = announcement.updatedAt)} />
{:else}
	<!-- One banner at a time, so wait until any announcement is dismissed -->
	<FeedbackBanner />
{/if}

{@render children()}

<Footer />

{#if appState.modals.length}
	<div class="modals-container" transition:fade={{ duration: 150, easing: sineInOut }}>
		{#each appState.modals as modal, idx (modal.id)}
			{#if idx === appState.modals.length - 1}
				<!-- Render backdrop behind the last modal in case multiple nested modals are opened -->
				<button class="modal-backdrop" type="button" onclick={popModal} aria-label="Close modal"></button>
			{/if}
			<modal.component {...modal.props} />
		{/each}
	</div>
{/if}

<div class="toasts-container">
	{#each appState.notifications as notification (notification.id)}
		<Toast {...notification.opts} dismiss={notification.dismiss} />
	{/each}
</div>

<style>
	.modals-container {
		z-index: 4;
	}

	.modal-backdrop {
		background-color: hsla(0, 0%, 0%, 0.7);
		/** Use svelte blur transition? */
		backdrop-filter: blur(10px);
		position: fixed;
		height: 100%;
		width: 100%;
		bottom: 0;
		left: 0;
	}

	.toasts-container {
		position: fixed;
		display: flex;
		flex-flow: column nowrap;
		align-items: flex-end;
		justify-content: flex-end;
		padding: 12px;
		bottom: 0;
		right: 0;
		z-index: 4;
		gap: 0.5em;
		overflow-y: hidden;
		max-height: 85vh;
		max-width: 475px;
		height: 100%;
		width: 100%;
		pointer-events: none;
		--mask: linear-gradient(to top, rgba(0, 0, 0, 1) 0, rgba(0, 0, 0, 1) 85%, rgba(0, 0, 0, 0) 95%, rgba(0, 0, 0, 0) 0) 100% 50% / 100% 100% repeat-x;
		-webkit-mask: var(--mask);
		mask: var(--mask);
		/** So padding-right isn't less when there's a scrollbar */
		scrollbar-gutter: stable;
	}

	@media (max-width: 450px) {
		.toasts-container {
			padding: 8px;
		}
	}
</style>

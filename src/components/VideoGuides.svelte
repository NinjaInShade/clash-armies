<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { getContext } from 'svelte';
	import { openLink } from '#client/army.ts';
	import type { VideoGuide } from '#server/api/VideoGuidesAPI.ts';
	import { formatCompactNumber, formatTimeAgo } from '#shared/format.ts';
	import { HTTPError } from '#shared/http.ts';
	import type { AppState } from '#types';
	import OpenInGameIcon from './OpenInGameIcon.svelte';

	type Props = {
		guides: VideoGuide[];
		armyId: number;
	};
	const { guides, armyId }: Props = $props();

	/** Videos shown at first, and how many more each "Show more" click adds */
	const PAGE_SIZE = 5;

	const LIST_FORMAT = new Intl.ListFormat('en', { type: 'conjunction' });

	const app = getContext<AppState>('app');
	const isAdmin = $derived(app.user?.hasRoles('admin') ?? false);

	let shownCount = $state(PAGE_SIZE);
	const shown = $derived(guides.slice(0, shownCount));
	const nextCount = $derived(Math.min(PAGE_SIZE, guides.length - shown.length));

	/** Videos whose player is showing, in place of their thumbnail */
	let playing = $state<string[]>([]);
	/** Channels whose avatar failed to load, so it's left out rather than shown broken */
	let failedAvatars = $state<string[]>([]);
	/** Videos showing how their army differs from this one */
	let showingDifferences = $state<string[]>([]);

	function differenceCount(guide: VideoGuide) {
		return guide.differences.more.length + guide.differences.fewer.length;
	}

	/** The parts the video's army has that this army leaves out, e.g. "a clan castle and pets" */
	function extras(guide: VideoGuide) {
		return LIST_FORMAT.format(guide.differences.extras);
	}

	function toggleDifferences(guide: VideoGuide) {
		const index = showingDifferences.indexOf(guide.videoId);
		if (index === -1) {
			showingDifferences.push(guide.videoId);
		} else {
			showingDifferences.splice(index, 1);
		}
	}

	function formatVideoDuration(seconds: number) {
		const h = Math.floor(seconds / 3600);
		const m = Math.floor((seconds % 3600) / 60);
		const s = String(seconds % 60).padStart(2, '0');
		return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
	}

	function channelURL(guide: VideoGuide) {
		if (guide.channel.handle) {
			return `https://www.youtube.com/@${guide.channel.handle}`;
		}
		return `https://www.youtube.com/channel/${guide.channel.id}`;
	}

	function openArmy(guide: VideoGuide) {
		openLink(`https://link.clashofclans.com/en?action=CopyArmy&army=${guide.shareCode}`);
	}

	async function setHidden(guide: VideoGuide, hidden: boolean) {
		try {
			await app.http.post('/api/videos/hidden', { videoId: guide.videoId, armyId, hidden });
			await refreshAll();
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? String(err.errors ?? err.message) : 'Something went wrong';
			app.notify({ title: `Failed to ${hidden ? 'hide' : 'show'} video`, description, theme: 'failure' });
		}
	}
</script>

<ul class="video-guides">
	{#each shown as guide (guide.videoId)}
		{@const showDifferences = showingDifferences.includes(guide.videoId)}
		<li class="video-guide" class:hidden={guide.hidden}>
			<div class="player">
				{#if playing.includes(guide.videoId)}
					<iframe
						src="https://www.youtube-nocookie.com/embed/{guide.videoId}?autoplay=1"
						title={guide.title}
						allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
						allowfullscreen
					></iframe>
				{:else}
					<button class="thumbnail" onclick={() => playing.push(guide.videoId)} aria-label="Play {guide.title}">
						<img src="https://i.ytimg.com/vi/{guide.videoId}/mqdefault.jpg" alt="" loading="lazy" />

						<!-- 0 for live streams -->
						{#if guide.durationSec}
							<span class="duration">{formatVideoDuration(guide.durationSec)}</span>
						{/if}
					</button>
				{/if}
			</div>
			<div class="details">
				<div class="heading">
					<span class="similarity" title="How similar the video's army is to this one">{Math.round(guide.similarity * 100)}% match</span>
					<a class="title" href="https://www.youtube.com/watch?v={guide.videoId}" target="_blank" rel="noreferrer">{guide.title}</a>
				</div>
				<div class="meta">
					<a class="channel" href={channelURL(guide)} target="_blank" rel="noreferrer">
						{#if guide.channel.avatarUrl && !failedAvatars.includes(guide.channel.id)}
							<img src={guide.channel.avatarUrl} alt="" loading="lazy" onerror={() => failedAvatars.push(guide.channel.id)} />
						{/if}
						{guide.channel.title}
					</a>
					<span>{formatCompactNumber(guide.viewCount)} views · {formatTimeAgo(guide.publishedAt)}</span>
				</div>
				{#if !differenceCount(guide)}
					<span class="same">
						Same army{#if guide.differences.extras.length}, and the video's also has {extras(guide)}{/if}
					</span>
				{/if}
				<div class="actions">
					<button class="utility-btn regular" onclick={() => openArmy(guide)} title="Open the video's army in Clash of Clans">
						<OpenInGameIcon />
						Open their army
					</button>
					{#if differenceCount(guide)}
						<button
							class="utility-btn regular"
							onclick={() => toggleDifferences(guide)}
							aria-expanded={showDifferences}
							aria-controls="differences-{guide.videoId}"
							title="How the video's army differs from this one"
						>
							{showDifferences ? 'Hide differences' : 'Show differences'}
						</button>
					{/if}
					{#if isAdmin}
						<button class="utility-btn regular" onclick={() => setHidden(guide, !guide.hidden)} title="Only admins see hidden videos">
							{guide.hidden ? 'Show video' : 'Hide video'}
						</button>
					{/if}
				</div>
				{#if showDifferences}
					<ul class="differences" id="differences-{guide.videoId}" aria-label="How the video's army differs">
						{#each guide.differences.more as item (item)}
							<li class="more">+{item}</li>
						{/each}
						{#each guide.differences.fewer as item (item)}
							<li class="fewer">−{item}</li>
						{/each}
						{#if guide.differences.extras.length}
							<li class="extras">Also has {extras(guide)}</li>
						{/if}
					</ul>
				{/if}
			</div>
		</li>
	{/each}
</ul>
{#if shown.length < guides.length}
	<button class="utility-btn regular show-more" onclick={() => (shownCount += PAGE_SIZE)}>Show {nextCount} more</button>
{/if}

<style>
	.show-more {
		margin-top: 16px;
	}

	.video-guides {
		--match: hsl(123, 45%, 72%);

		display: flex;
		flex-flow: column nowrap;
		gap: 16px;
	}

	.video-guide {
		display: grid;
		grid-template-columns: 240px 1fr;
		gap: 16px;

		&.hidden {
			opacity: 0.5;
		}
	}

	.player {
		aspect-ratio: 16 / 9;
		border-radius: 6px;
		overflow: hidden;
		background-color: var(--grey-900);

		& iframe {
			width: 100%;
			height: 100%;
			border: none;
		}
	}

	.thumbnail {
		position: relative;
		display: block;
		width: 100%;
		height: 100%;
		padding: 0;
		cursor: pointer;

		& img {
			display: block;
			width: 100%;
			height: 100%;
			object-fit: cover;
		}

		& .duration {
			position: absolute;
			right: 6px;
			bottom: 6px;
			border-radius: 4px;
			padding: 2px 4px;
			background-color: rgb(0 0 0 / 80%);
			color: var(--grey-100);
			font-size: var(--fs-sm);
			line-height: var(--fs-sm);
		}
	}

	.details {
		display: flex;
		flex-flow: column nowrap;
		gap: 8px;
		min-width: 0;
	}

	.heading {
		display: flex;
		align-items: flex-start;
		gap: 10px;
	}

	.similarity {
		flex: none;
		border-radius: 4px;
		padding: 4px 7px;
		background-color: hsl(123, 35%, 50%, 0.2);
		color: var(--match);
		font-size: var(--fs-sm);
		line-height: var(--fs-sm);
		font-weight: 700;
		white-space: nowrap;
	}

	.title {
		display: -webkit-box;
		-webkit-line-clamp: 2;
		line-clamp: 2;
		-webkit-box-orient: vertical;
		overflow: hidden;
		color: var(--grey-100);
		font-weight: 600;
		line-height: 1.3;

		&:hover {
			text-decoration: underline;
		}
	}

	.meta {
		display: flex;
		flex-flow: row wrap;
		align-items: center;
		color: var(--grey-400);
		font-size: var(--fs-sm);
		gap: 4px 10px;
	}

	.channel {
		display: flex;
		align-items: center;
		color: var(--grey-300);
		gap: 6px;

		& img {
			width: 20px;
			height: 20px;
			border-radius: 50%;
		}

		&:hover {
			text-decoration: underline;
		}
	}

	.differences {
		display: flex;
		flex-flow: row wrap;
		align-items: center;
		font-size: var(--fs-sm);
		margin-top: 2px;
		gap: 4px;

		& li {
			border-radius: 4px;
			padding: 2px 6px;
		}

		& .more {
			background-color: hsl(123, 35%, 50%, 0.14);
			color: var(--match);
		}

		& .fewer {
			background-color: hsl(0, 35%, 60%, 0.14);
			color: hsl(0, 55%, 80%);
		}
	}

	.same,
	.differences .extras {
		font-size: var(--fs-sm);
		color: var(--grey-400);
	}

	.actions {
		display: flex;
		flex-flow: row wrap;
		gap: 0.5em;
		margin-top: 2px;

		/* A step smaller than the army's own buttons, to suit the card */
		& .utility-btn {
			--pad: 7px 9px;
			--gap: 8px;
			--fs: 13px;
			--icon-height: 13px;
		}
	}

	@media (max-width: 750px) {
		.video-guide {
			grid-template-columns: 1fr;
			gap: 12px;
		}

		.video-guides {
			gap: 24px;
		}

		.heading {
			flex-flow: column nowrap;
			gap: 8px;
		}
	}
</style>

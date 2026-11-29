<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import Alert from '#components/Alert.svelte';
	import Button from '#components/Button.svelte';
	import Input from '#components/Input.svelte';
	import Table, { type Column } from '#components/Table.svelte';
	import type { VideoGuidesOverview, VideoGuidesRun } from '#server/api/VideoGuidesAPI.ts';
	import { formatCount, formatDate, formatNumber, formatTime, formatTimeFromNow, formatTimespan } from '#shared/format.ts';
	import { HTTPError } from '#shared/http.ts';
	import type { AppState } from '#types';
	import RemoveChannel from './RemoveChannel.svelte';
	import StatsCard from './StatsCard.svelte';

	type ChannelRow = VideoGuidesOverview['channels'][number];
	type UnmatchedRow = VideoGuidesOverview['unmatched'][number];

	const app = getContext<AppState>('app');

	let overview = $state<VideoGuidesOverview | null>(null);
	let loadError = $state<string | null>(null);
	let refreshedAt = $state<number | null>(null);
	let running = $state(false);
	let newChannel = $state<string | null>(null);

	const totals = $derived.by(() => {
		const rows = overview?.channels ?? [];
		return {
			videos: rows.reduce((sum, row) => sum + row.videos, 0),
			armies: rows.reduce((sum, row) => sum + row.armies, 0),
			shown: rows.reduce((sum, row) => sum + row.shown, 0),
		};
	});

	const lastRunDetail = $derived.by(() => {
		if (overview?.lastRun) {
			return `${formatCount(overview.lastRun.newVideos, 'new video')}, ${formatNumber(overview.lastRun.refreshedVideos)} refreshed, took ${formatTimespan(overview.lastRun.durationMs)}`;
		} else if (overview?.hasKey) {
			return 'Runs every hour';
		} else {
			return undefined;
		}
	});

	function percent(value: number | null) {
		return value === null ? '-' : `${Math.round(value * 100)}%`;
	}

	const channelColumns: Column<ChannelRow>[] = [
		{
			key: 'title',
			label: 'Channel',
			render: (row: ChannelRow) => (row.handle ? `${row.title} (@${row.handle})` : row.title),
		},
		{ key: 'videos', label: 'Videos', width: '100px', title: `Uploads within the window`, render: (row: ChannelRow) => formatNumber(row.videos) },
		{ key: 'withArmies', label: 'With armies', width: '130px', title: 'Videos with army links', render: (row: ChannelRow) => formatNumber(row.withArmies) },
		{ key: 'armies', label: 'Army links', width: '120px', render: (row: ChannelRow) => formatNumber(row.armies) },
		{
			key: 'shown',
			label: 'Shown',
			width: '130px',
			title: 'Army links shown on at least one army page',
			render: (row: ChannelRow) => (row.armies ? `${formatNumber(row.shown)} (${percent(row.shown / row.armies)})` : '-'),
		},
		{
			key: 'lastScannedAt',
			label: 'Last scanned',
			width: '150px',
			value: (row: ChannelRow) => row.lastScannedAt ?? 0,
			render: (row: ChannelRow) => (row.lastScannedAt ? formatTimeFromNow(row.lastScannedAt) : 'Never'),
		},
		{ key: 'addedBy', label: 'Added by', width: '125px', render: (row: ChannelRow) => row.addedBy ?? 'Seeded' },
		{ key: 'actions', label: '', width: '130px', component: (row: ChannelRow) => [RemoveChannel, { onRemove: () => removeChannel(row) }] },
	];

	const unmatchedColumns: Column<UnmatchedRow>[] = [
		{ key: 'publishedAt', label: 'Published', width: '140px', render: (row: UnmatchedRow) => formatDate(row.publishedAt) },
		{ key: 'channelTitle', label: 'Channel', width: '175px' },
		{ key: 'title', label: 'Video' },
		{
			key: 'townHalls',
			label: 'TH',
			width: '80px',
			align: 'center',
			title: 'The town halls it is likely for',
			value: (row: UnmatchedRow) => row.townHalls[0] ?? 0,
			render: (row: UnmatchedRow) => (row.townHalls.length ? row.townHalls.join('/') : 'Unclear'),
		},
		{ key: 'name', label: 'Core troops', width: '160px', render: (row: UnmatchedRow) => row.name ?? '-' },
		{
			key: 'bestSimilarity',
			label: 'Closest',
			width: '110px',
			title: 'The most similar army with the same core troops',
			value: (row: UnmatchedRow) => row.bestSimilarity ?? -1,
			render: (row: UnmatchedRow) => (row.bestSimilarity === null ? 'No army' : percent(row.bestSimilarity)),
		},
	];

	async function refresh() {
		try {
			overview = await app.http.get<VideoGuidesOverview>('/api/videos');
			refreshedAt = Date.now();
			loadError = null;
		} catch (err: unknown) {
			loadError = err instanceof HTTPError ? err.message : 'Failed to load the YouTube overview';
		}
	}

	async function runNow() {
		running = true;
		try {
			const run = await app.http.post<VideoGuidesRun>('/api/videos/run', {});
			app.notify({
				title: run.error ? 'Run stopped early' : 'Run done',
				description: run.error ?? `${run.newVideos} new videos, ${run.refreshedVideos} refreshed, ${run.matches} matches`,
				theme: run.error ? 'failure' : 'success',
			});
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? err.message : 'Something went wrong';
			app.notify({ title: 'Failed to run', description, theme: 'failure' });
		} finally {
			running = false;
		}
		await refresh();
	}

	async function addChannel() {
		if (!newChannel) {
			return;
		}
		try {
			const channel = await app.http.post<{ title: string }>('/api/videos/channels', { channel: newChannel });
			app.notify({ title: 'Channel added', description: `${channel.title}'s uploads are being scanned`, theme: 'success' });
			newChannel = null;
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? err.message : 'Something went wrong';
			app.notify({ title: 'Failed to add channel', description, theme: 'failure' });
		}
		await refresh();
	}

	async function removeChannel(row: ChannelRow) {
		const confirmed = await app.confirm(`Remove ${row.title}? Their videos stop showing on army pages straight away.`);
		if (!confirmed) {
			return;
		}
		try {
			await app.http.delete('/api/videos/channels', { id: row.id });
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? err.message : 'Something went wrong';
			app.notify({ title: 'Failed to remove channel', description, theme: 'failure' });
		}
		await refresh();
	}

	onMount(refresh);
</script>

<section class="status">
	<div class="table-above">
		<div>
			<h2>Status</h2>
			<p class="body">Army links found in creators' YouTube videos, matched to armies{refreshedAt ? ` (as of ${formatTime(refreshedAt)})` : ''}</p>
		</div>
		<div class="actions">
			<Button onClick={refresh}>Refresh</Button>
			<Button onClick={runNow} disabled={running}>{running ? 'Running...' : 'Run now'}</Button>
		</div>
	</div>

	{#if loadError}
		<div class="alerts">
			<Alert theme="danger">{loadError}</Alert>
		</div>
	{/if}

	{#if !overview}
		{#if !loadError}
			<p class="body">Loading...</p>
		{/if}
	{:else}
		<div class="alerts">
			{#if !overview.hasKey}
				<Alert>No YouTube API key is set, so no videos are scanned and channels can't be added ("Run now" only matches stored videos).</Alert>
			{/if}
			{#if overview.lastRun?.error}
				<Alert theme="danger">The last run stopped early: {overview.lastRun.error}</Alert>
			{/if}
		</div>

		<div class="stats-grid">
			<StatsCard title="Last run" value={overview.lastRun ? formatTimeFromNow(overview.lastRun.at) : 'Not since starting'} detail={lastRunDetail}>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path
						d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"
					/>
				</svg>
			</StatsCard>
			<StatsCard
				title="Army links shown"
				value="{formatNumber(totals.shown)} of {formatNumber(totals.armies)}"
				detail="In {formatCount(totals.videos, 'video')} from the last {overview.windowDays} days, shown when at least {percent(overview.minSimilarity)} alike"
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path
						d="M10 16.5l6-4.5-6-4.5v9zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"
					/>
				</svg>
			</StatsCard>
			<StatsCard
				title="Quota used today"
				value="{formatNumber(overview.requests.quotaToday)} / 10,000"
				detail={overview.requests.lastFailure
					? `Last failure ${formatTimeFromNow(overview.requests.lastFailure.at)}: ${overview.requests.lastFailure.message}`
					: `${formatCount(overview.requests.sent, 'request')} since starting, none failed`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z" />
				</svg>
			</StatsCard>
		</div>
	{/if}
</section>

{#if overview}
	<section class="channels">
		<div class="table-above">
			<div>
				<h2>Channels ({overview.channels.length})</h2>
				<p class="body">Creators whose uploads are scanned for army links</p>
			</div>
			<form
				class="actions"
				onsubmit={(ev) => {
					ev.preventDefault();
					addChannel();
				}}
			>
				<Input bind:value={newChannel} placeholder="@handle, channel URL or ID" disabled={!overview.hasKey} />
				<Button type="submit" disabled={!overview.hasKey || !newChannel}>Add</Button>
			</form>
		</div>
		<div class="table-container">
			<Table data={overview.channels} columns={channelColumns} defaultSortKey="title" defaultSortDir="asc" selectable={false} />
		</div>
	</section>

	<section class="unmatched">
		<div class="table-above">
			<div>
				<h2>Not shown ({overview.unmatched.length})</h2>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.unmatched} columns={unmatchedColumns} defaultSortKey="publishedAt" selectable={false} />
		</div>
	</section>
{/if}

<style>
	section {
		padding-bottom: 24px;

		&:last-of-type {
			padding-bottom: 50px;
		}
	}

	.table-above {
		display: flex;
		justify-content: space-between;
		align-items: flex-end;
		margin-bottom: 1em;
		gap: 0.5em;

		& h2 {
			color: var(--primary-400);

			+ p {
				margin-top: 0.15em;
			}
		}

		@media (max-width: 700px) {
			flex-flow: column nowrap;
			align-items: stretch;
		}
	}

	.actions {
		display: flex;
		align-items: center;
		gap: 0.5em;
	}

	.alerts:not(:empty) {
		display: flex;
		flex-flow: column nowrap;
		gap: 0.5em;
		margin-bottom: 1em;
	}

	.table-container {
		display: flex;
		max-height: 600px;
	}

	.stats-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
		grid-auto-rows: 1fr;
		height: 100%;
		width: 100%;
		gap: 1.5em;
	}
</style>

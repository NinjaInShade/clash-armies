<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import Alert from '#components/Alert.svelte';
	import Button from '#components/Button.svelte';
	import Table from '#components/Table.svelte';
	import THWidgetDisplay from '#components/THWidgetDisplay.svelte';
	import type { ClashOverview } from '#server/api/ClashAdminAPI.ts';
	import type { CollectorActivity } from '#server/clash/BattleCollector.ts';
	import { formatCount, formatDay, formatNumber, formatTime, formatTimeFromNow, formatTimespan } from '#shared/format.ts';
	import { HTTPError } from '#shared/http.ts';
	import type { AppState } from '#types';
	import EditClashConfig from './EditClashConfig.svelte';
	import StatsCard from './StatsCard.svelte';

	type TownHallRow = ClashOverview['townHalls'][number];
	type DayRow = ClashOverview['battlesPerDay'][number];
	type FailureRow = ClashOverview['requests']['failures'][number];
	type PartitionRow = ClashOverview['partitions'][number];

	const ACTIVITY_LABELS: Record<CollectorActivity, string> = {
		stopped: 'Stopped',
		starting: 'Starting',
		paused: 'Paused',
		discovering: 'Discovering',
		polling: 'Polling',
		idle: 'Idle',
		busy: 'Waiting (server busy)',
		maintenance: 'Waiting (maintenance)',
		retrying: 'Retrying after a failure',
	};

	const FAILURE_LABELS: Record<number, string> = {
		0: 'No response',
		200: 'Unexpected response',
		400: 'Bad request',
		403: 'Forbidden (token or IP)',
		404: 'Not found',
		429: 'Rate limited',
		500: 'Server error',
		502: 'Bad gateway',
		504: 'Gateway timeout',
	};

	const app = getContext<AppState>('app');

	let overview = $state<ClashOverview | null>(null);
	let loadError = $state<string | null>(null);
	let refreshedAt = $state<number | null>(null);

	const collection = $derived.by(() => {
		if (!overview) {
			return null;
		}
		const { hasToken, collector, settings } = overview;
		if (!hasToken) {
			return { label: 'Not running', detail: 'No API token set' };
		}
		if (!collector.enabled || !collector.running) {
			return { label: 'Not running', detail: 'Disabled' };
		}
		const label = settings.paused ? 'Paused' : ACTIVITY_LABELS[collector.activity];
		return { label, detail: `Running since ${formatTime(collector.totals.since)}` };
	});

	const quotaTotal = $derived(overview?.townHalls.reduce((sum, row) => sum + row.quota, 0) ?? 0);
	const failureTotal = $derived(overview?.requests.failures.reduce((sum, row) => sum + row.count, 0) ?? 0);
	const rateLimited = $derived(overview?.requests.failures.find((row) => row.status === 429)?.count ?? 0);

	const townHallColumns = [
		{
			key: '',
			component: (row: TownHallRow) => [THWidgetDisplay, { level: row.townHall }],
			width: '65px',
			cellStyle: 'justify-content: center; overflow-y: hidden',
		},
		{ key: 'townHall', label: 'Town Hall', width: '120px' },
		{ key: 'tracked', label: 'Tracked', width: '100px', render: (row: TownHallRow) => `${formatNumber(row.tracked)} / ${formatNumber(row.quota)}` },
		{ key: 'battles7d', label: 'Battles (7 days)', width: '150px', render: (row: TownHallRow) => formatNumber(row.battles7d) },
		{ key: 'windowBattles', label: 'In window', width: '120px', render: (row: TownHallRow) => formatNumber(row.windowBattles) },
		{
			key: 'countedBattles',
			label: 'Counted',
			width: '140px',
			render: (row: TownHallRow) => {
				const share = row.windowBattles ? ` - ${Math.round((row.countedBattles / row.windowBattles) * 100)}%` : '';
				return `${formatNumber(row.countedBattles)}${share}`;
			},
		},
		{
			key: 'tiers',
			label: 'Tracked by tier',
			value: (row: TownHallRow) => row.tiers[0]?.tier ?? -1,
			render: (row: TownHallRow) => row.tiers.map((tier) => `${tier.name}: ${formatNumber(tier.players)}`).join(', ') || '-',
		},
	];

	const dayColumns = [
		{ key: 'day', label: 'Day (UTC)', width: '160px', render: (row: DayRow) => formatDay(row.day) },
		{ key: 'battles', label: 'Battles', render: (row: DayRow) => formatNumber(row.battles) },
		{ key: 'attackers', label: 'Attackers', render: (row: DayRow) => formatNumber(row.attackers) },
	];

	const failureColumns = [
		{ key: 'status', label: 'Status', width: '100px' },
		{
			key: 'label',
			label: 'Meaning',
			value: (row: FailureRow) => FAILURE_LABELS[row.status] ?? '',
			render: (row: FailureRow) => FAILURE_LABELS[row.status] ?? '-',
		},
		{ key: 'count', label: 'Requests', width: '120px', render: (row: FailureRow) => formatNumber(row.count) },
	];

	const partitionColumns = [
		{ key: 'name', label: 'Partition' },
		{
			key: 'end',
			label: 'Until (UTC)',
			value: (row: PartitionRow) => row.end ?? Infinity,
			render: (row: PartitionRow) => (row.end === null ? '-' : formatDay(row.end)),
		},
		{ key: 'rows', label: 'Rows (estimate)', render: (row: PartitionRow) => formatNumber(row.rows) },
	];

	onMount(async () => {
		await refresh();
	});

	async function refresh() {
		try {
			overview = await app.http.get<ClashOverview>('/api/clash');
			refreshedAt = Date.now();
			loadError = null;
		} catch (err: unknown) {
			loadError = err instanceof HTTPError ? err.message : 'Failed to load the Clash API overview';
		}
	}

	async function togglePaused() {
		if (!overview) {
			return;
		}

		const paused = !overview.settings.paused;

		let confirmMessage: string;
		if (paused) {
			confirmMessage = 'Pause every Clash API request? Discovery and polling stop until resumed, including after restarts.';
		} else {
			confirmMessage = 'Resume Clash API requests? Discovery and polling carry on straight away.';
		}
		const confirmed = await app.confirm(confirmMessage);
		if (!confirmed) {
			return;
		}

		try {
			await app.http.post('/api/clash/paused', { paused });
			app.notify({ title: paused ? 'Paused' : 'Resumed', description: `Clash API requests ${paused ? 'paused' : 'resumed'}`, theme: 'success' });
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? err.message : 'Something went wrong';
			app.notify({ title: `Failed to ${paused ? 'pause' : 'resume'}`, description, theme: 'failure' });
		}
		await refresh();
	}

	async function requestDiscovery() {
		const confirmed = await app.confirm('Run player discovery now? Polling pauses while it runs.');
		if (!confirmed) {
			return;
		}

		try {
			await app.http.post('/api/clash/discover', {});
			app.notify({ title: 'Discovery started', description: 'Player discovery runs in the background', theme: 'success' });
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? err.message : 'Something went wrong';
			app.notify({ title: 'Failed to start discovery', description, theme: 'failure' });
		}
		await refresh();
	}
</script>

<section class="status">
	<div class="table-above">
		<div>
			<h2>Status</h2>
			<p class="body">Battle collection from the Clash of Clans API{refreshedAt ? ` (as of ${formatTime(refreshedAt)})` : ''}</p>
		</div>
		<div class="actions">
			<Button onClick={refresh}>Refresh</Button>
			{#if overview}
				<Button onClick={requestDiscovery} disabled={!overview.collector.running || overview.settings.paused || overview.collector.activity === 'discovering'}>
					{overview.collector.activity === 'discovering' ? 'Discovering...' : 'Run discovery now'}
				</Button>
				<Button onClick={togglePaused} theme={overview.settings.paused ? undefined : 'danger'}>
					{overview.settings.paused ? 'Resume' : 'Pause'}
				</Button>
			{/if}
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
			{#if !overview.hasToken}
				<Alert theme="danger">No <code>COC_API_TOKEN</code> is set, so nothing is being collected.</Alert>
			{/if}
			{#if overview.settings.paused}
				<Alert>
					Clash API requests are paused{overview.settings.pausedBy ? ` (by ${overview.settings.pausedBy})` : ''}. Nothing is collected until resumed (including
					after restarts).
				</Alert>
			{/if}
			{#if overview.newTownHall}
				{@const { townHall, quotaFrom } = overview.newTownHall}
				<Alert>
					TH{townHall} has no quota of its own yet, so it takes TH{quotaFrom}'s. Quotas were set when TH{quotaFrom} was the newest town hall, so they're worth reviewing.
				</Alert>
			{/if}
			{#if overview.pmaxRows > 0}
				<Alert theme="danger">
					{formatNumber(overview.pmaxRows)} battles are in the <code>pmax</code> partition, so partition upkeep isn't keeping up (see server logs).
				</Alert>
			{/if}
			{#if overview.unknownBattles > 0}
				{@const unknown = overview.collector.unknownIds.map((id) => `${id.type} ${id.clashId}`).join(', ')}
				<Alert>
					{formatNumber(overview.unknownBattles)} battles have IDs the game data doesn't know{overview.collector.unknownIds.length ? ` (${unknown})` : ''}, so
					the game data likely needs updating (they will be re-parsed on startup).
				</Alert>
			{/if}
		</div>

		<div class="stats-grid">
			<StatsCard title="Collection" value={collection?.label ?? '-'} detail={collection?.detail}>
				{#if overview.settings.paused}
					<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
						<path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
					</svg>
				{:else}
					<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
						<path d="M8 5v14l11-7z" />
					</svg>
				{/if}
			</StatsCard>
			<StatsCard
				title="Tracked players"
				value={`${formatNumber(overview.polling.tracked)} / ${formatNumber(quotaTotal)}`}
				detail={`${formatCount(overview.polling.neverPolled, 'player')} not polled yet`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
				</svg>
			</StatsCard>
			<StatsCard
				title="Polling lag"
				value={overview.polling.due ? `${formatTimespan(overview.polling.maxOverdueMs)} behind` : 'Up to date'}
				detail={`${formatCount(overview.polling.due, 'player')} due`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path
						d="M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z"
					/>
				</svg>
			</StatsCard>
			<StatsCard
				title="Battles today"
				value={formatNumber(overview.battlesPerDay.at(-1)?.battles ?? 0)}
				detail={`Yesterday: ${formatNumber(overview.battlesPerDay.at(-2)?.battles ?? 0)}`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z" />
				</svg>
			</StatsCard>
			<StatsCard
				title="Next discovery"
				value={overview.collector.nextDiscoveryAt ? formatTimeFromNow(overview.collector.nextDiscoveryAt) : '-'}
				detail={overview.collector.lastDiscovery
					? `Last: ${overview.collector.lastDiscovery.added} added, ${overview.collector.lastDiscovery.replaced} replaced, ${formatNumber(overview.collector.lastDiscovery.freeSlots)} slots free`
					: 'Not run since starting'}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path
						d="M15.5 14h-.79l-.28-.27A6.47 6.47 0 0 0 16 9.5 6.5 6.5 0 1 0 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"
					/>
				</svg>
			</StatsCard>
			<StatsCard
				title="Requests"
				value={formatNumber(overview.requests.sent)}
				detail={`${formatNumber(failureTotal)} failed, ${formatNumber(rateLimited)} rate limited`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path
						d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"
					/>
				</svg>
			</StatsCard>
			<StatsCard
				title="Collection failures"
				value={formatNumber(overview.collector.totals.failures)}
				detail={`${formatCount(overview.collector.totals.untracked, 'player')} gone, since starting`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
				</svg>
			</StatsCard>
		</div>
	{/if}
</section>

{#if overview}
	<section class="settings">
		<div class="table-above">
			<div>
				<h2>Settings</h2>
				<p class="body">
					Changes apply immediately {overview.settings.updatedAt
						? ` (last changed ${formatTime(overview.settings.updatedAt)}${overview.settings.updatedBy ? ` by ${overview.settings.updatedBy}` : ''})`
						: ''}
				</p>
			</div>
			<div class="actions"></div>
		</div>
		<EditClashConfig config={overview.settings.config} defaults={overview.settings.defaults} onSaved={refresh} />
	</section>

	<section class="town-halls">
		<div class="table-above">
			<div>
				<h2>Town halls</h2>
				<p class="body">Quota and battle data per town hall</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.townHalls} columns={townHallColumns} defaultSortKey="townHall" selectable={false} />
		</div>
	</section>

	<section class="battles">
		<div class="table-above">
			<div>
				<h2>Battles per day</h2>
				<p class="body">New battles stored, and distinct attackers, over the last 14 days</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.battlesPerDay} columns={dayColumns} defaultSortKey="day" selectable={false} />
		</div>
	</section>

	<section class="requests">
		<div class="table-above">
			<div>
				<h2>Failed requests</h2>
				<p class="body">
					By status, since {formatTime(overview.requests.since)} ({formatNumber(overview.requests.retries)} retries){overview.requests.lastFailure
						? `. Last: ${overview.requests.lastFailure.message} (${formatTimeFromNow(overview.requests.lastFailure.at)})`
						: ''}
				</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.requests.failures} columns={failureColumns} defaultSortKey="count" selectable={false} />
		</div>
	</section>

	<section class="partitions">
		<div class="table-above">
			<div>
				<h2>Battle partitions</h2>
				<p class="body">Partitions of <code>api_battles</code> by month (table sizes are on the App tab)</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.partitions} columns={partitionColumns} defaultSortKey="end" defaultSortDir="asc" selectable={false} />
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

<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import Alert from '#components/Alert.svelte';
	import Button from '#components/Button.svelte';
	import Table from '#components/Table.svelte';
	import THWidgetDisplay from '#components/THWidgetDisplay.svelte';
	import type { LiveMetaOverview, TownHallDiagnostics } from '#server/api/LiveMetaAdminAPI.ts';
	import { formatCount, formatNumber, formatTime, formatTimeFromNow, formatTimespan } from '#shared/format.ts';
	import { HTTPError } from '#shared/http.ts';
	import type { AppState } from '#types';
	import EditLiveMetaConfig from './EditLiveMetaConfig.svelte';
	import StatsCard from './StatsCard.svelte';

	type TierRow = { townHall: number; tier: number | null; name: string; battles: number; share: number };

	const app = getContext<AppState>('app');

	let overview = $state<LiveMetaOverview | null>(null);
	let loadError = $state<string | null>(null);
	let refreshedAt = $state<number | null>(null);
	let running = $state(false);

	const totals = $derived.by(() => {
		const rows = overview?.townHalls ?? [];
		return {
			listed: rows.reduce((sum, row) => sum + row.listed, 0),
			atRisk: rows.reduce((sum, row) => sum + row.atRisk, 0),
			retired: rows.reduce((sum, row) => sum + row.retired, 0),
		};
	});

	// Every town hall's battles by tier, as one table
	const tierRows = $derived.by<TierRow[]>(() => {
		return (overview?.townHalls ?? []).flatMap((row) => {
			const total = row.tiers.reduce((sum, tier) => sum + tier.battles, 0);
			return row.tiers.map((tier) => ({ townHall: row.townHall, ...tier, share: total ? tier.battles / total : 0 }));
		});
	});

	function percent(value: number) {
		return `${(value * 100).toFixed(1)}%`;
	}

	function floorName(floor: number | null) {
		if (floor === null) {
			return 'None';
		}
		return overview?.townHalls.flatMap((row) => row.tiers).find((tier) => tier.tier === floor)?.name ?? `Tier ${floor}`;
	}

	const townHallColumns = [
		{
			key: '',
			component: (row: TownHallDiagnostics) => [THWidgetDisplay, { level: row.townHall }],
			width: '65px',
			cellStyle: 'justify-content: center; overflow-y: hidden',
		},
		{ key: 'townHall', label: 'Town Hall', width: '110px' },
		{ key: 'floor', label: 'Floor', value: (row: TownHallDiagnostics) => row.floor ?? -1, render: (row: TownHallDiagnostics) => floorName(row.floor) },
		{
			key: 'eligible',
			label: 'Eligible',
			title: 'Armies eligible for ranking with the current floor',
			value: (row: TownHallDiagnostics) => row.eligible,
			render: (row: TownHallDiagnostics) => formatNumber(row.eligible),
		},
		{ key: 'listed', label: 'Listed', render: (row: TownHallDiagnostics) => formatNumber(row.listed) },
		{ key: 'atRisk', label: 'At risk', title: 'Listed, but ranked outside the max list size', render: (row: TownHallDiagnostics) => formatNumber(row.atRisk) },
		{ key: 'retired', label: 'Retired', render: (row: TownHallDiagnostics) => formatNumber(row.retired) },
		{
			key: 'listedCoverage',
			label: 'Coverage',
			title: 'Share of counted battles that are of listed armies',
			render: (row: TownHallDiagnostics) => percent(row.listedCoverage),
		},
		{
			key: 'hittingDown',
			label: 'Hitting down',
			title: 'Share of battles against a lower town hall (never counted)',
			render: (row: TownHallDiagnostics) => percent(row.hittingDown),
		},
	];

	// One column per floor compared (the same for every town hall)
	const floorColumns = $derived([
		{ key: 'townHall', label: 'Town Hall', width: '110px' },
		...(overview?.townHalls[0]?.eligibleByFloor ?? []).map((option, i) => ({
			key: `floor-${option.floor ?? 'none'}`,
			label: floorName(option.floor),
			value: (row: TownHallDiagnostics) => row.eligibleByFloor[i]?.eligible ?? 0,
			render: (row: TownHallDiagnostics) => {
				const eligible = formatNumber(row.eligibleByFloor[i]?.eligible ?? 0);
				return row.eligibleByFloor[i]?.floor === row.floor ? `${eligible} (current)` : eligible;
			},
		})),
	]);

	const tierColumns = [
		{ key: 'townHall', label: 'Town Hall', width: '110px' },
		{ key: 'name', label: 'Attacker tier', value: (row: TierRow) => row.tier ?? -1 },
		{ key: 'battles', label: 'Battles', render: (row: TierRow) => formatNumber(row.battles) },
		{ key: 'share', label: 'Share of town hall', render: (row: TierRow) => percent(row.share) },
	];

	async function refresh() {
		try {
			overview = await app.http.get<LiveMetaOverview>('/api/meta');
			refreshedAt = Date.now();
			loadError = null;
		} catch (err: unknown) {
			loadError = err instanceof HTTPError ? err.message : 'Failed to load the Live Meta overview';
		}
	}

	async function runListing() {
		const confirmed = await app.confirm('Run listing now?');
		if (!confirmed) {
			return;
		}

		running = true;
		try {
			const run = await app.http.post<LiveMetaOverview['lastRun']>('/api/meta/run', {});
			app.notify({
				title: 'Listing done',
				description: `${run?.listed.length ?? 0} listed, ${run?.retired.length ?? 0} retired, ${run?.refreshed.length ?? 0} refreshed`,
				theme: 'success',
			});
		} catch (err: unknown) {
			const description = err instanceof HTTPError ? err.message : 'Something went wrong';
			app.notify({ title: 'Failed to run listing', description, theme: 'failure' });
		} finally {
			running = false;
		}
		await refresh();
	}

	onMount(refresh);
</script>

<section class="status">
	<div class="table-above">
		<div>
			<h2>Status</h2>
			<p class="body">Scoring and listing of armies from collected battles{refreshedAt ? ` (as of ${formatTime(refreshedAt)})` : ''}</p>
		</div>
		<div class="actions">
			<Button onClick={refresh}>Refresh</Button>
			<Button onClick={runListing} disabled={running}>{running ? 'Running...' : 'Run listing now'}</Button>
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
			{#if !overview.hourly}
				<Alert>No <code>COC_API_TOKEN</code> is set, so listing only runs from here ("Run listing now").</Alert>
			{/if}
			{#if overview.newTownHall}
				<Alert>
					TH{overview.newTownHall} has no tier floor yet, so all its battles count. Floors were set when an older town hall was the newest, so they're worth reviewing.
				</Alert>
			{/if}
			{#if overview.lastRun?.skippedTownHalls.length}
				<Alert>
					The last run skipped listing and retiring for TH{overview.lastRun.skippedTownHalls.join(', TH')}, as none of their tracked players were polled in the
					last day (a collection outage?).
				</Alert>
			{/if}
		</div>

		<div class="stats-grid">
			<StatsCard
				title="Last listing run"
				value={overview.lastRun ? formatTimeFromNow(overview.lastRun.at) : 'Not since starting'}
				detail={overview.lastRun ? `Took ${formatTimespan(overview.lastRun.durationMs)}, ${overview.hourly ? 'runs every hour' : 'manual only'}` : undefined}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path
						d="M12 4V1L8 5l4 4V6c3.31 0 6 2.69 6 6 0 1.01-.25 1.97-.7 2.8l1.46 1.46C19.54 15.03 20 13.57 20 12c0-4.42-3.58-8-8-8zm0 14c-3.31 0-6-2.69-6-6 0-1.01.25-1.97.7-2.8L5.24 7.74C4.46 8.97 4 10.43 4 12c0 4.42 3.58 8 8 8v3l4-4-4-4v3z"
					/>
				</svg>
			</StatsCard>
			<StatsCard
				title="Last run changes"
				value={overview.lastRun ? `${formatNumber(overview.lastRun.listed.length)} listed, ${formatNumber(overview.lastRun.retired.length)} retired` : '-'}
				detail={overview.lastRun
					? `${formatCount(overview.lastRun.refreshed.length, 'army', 'armies')} refreshed, ${formatCount(overview.lastRun.scored, 'army', 'armies')} scored`
					: undefined}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path d="M5 9.2h3V19H5zM10.6 5h2.8v14h-2.8zm5.6 8H19v6h-2.8z" />
				</svg>
			</StatsCard>
			<StatsCard
				title="Listed armies"
				value={formatNumber(totals.listed)}
				detail={`${formatNumber(totals.atRisk)} at risk, ${formatNumber(totals.retired)} retired`}
			>
				<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
					<path d="M3 13h8V3H3v10zm0 8h8v-6H3v6zm10 0h8V11h-8v10zm0-18v6h8V3h-8z" />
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
					Kept after restarts. Listings change on the next run, or straight away with "Run listing now"{overview.settings.updatedAt
						? ` (last changed ${formatTime(overview.settings.updatedAt)}${overview.settings.updatedBy ? ` by ${overview.settings.updatedBy}` : ''})`
						: ''}
				</p>
			</div>
			<div class="actions"></div>
		</div>
		<EditLiveMetaConfig config={overview.settings.config} defaults={overview.settings.defaults} onSaved={refresh} />
	</section>

	<section class="town-halls">
		<div class="table-above">
			<div>
				<h2>Town halls</h2>
				<p class="body">Listing per town hall, over the current window</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.townHalls} columns={townHallColumns} defaultSortKey="townHall" selectable={false} />
		</div>
	</section>

	<section class="floors">
		<div class="table-above">
			<div>
				<h2>Eligible armies by floor</h2>
				<p class="body">Armies that would be eligible with each floor, to pick a floor that keeps enough armies</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={overview.townHalls} columns={floorColumns} defaultSortKey="townHall" selectable={false} />
		</div>
	</section>

	<section class="tiers">
		<div class="table-above">
			<div>
				<h2>Battles by attacker tier</h2>
				<p class="body">Battles in the window that aren't hitting down, by the attacker's league tier at the time</p>
			</div>
			<div class="actions"></div>
		</div>
		<div class="table-container">
			<Table data={tierRows} columns={tierColumns} defaultSortKey="townHall" selectable={false} />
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

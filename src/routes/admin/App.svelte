<script lang="ts">
	import Table from '#components/Table.svelte';
	import THWidgetDisplay from '#components/THWidgetDisplay.svelte';
	import UnitTableDisplay from '#components/UnitTableDisplay.svelte';
	import { formatBytes, formatNumber, formatTime } from '#shared/format.ts';
	import type { Unit, TownHall } from '#shared/gameData.ts';
	import type { AppStats } from './+page.server';
	import EditAnnouncement from './EditAnnouncement.svelte';
	import EditMetricWeights from './EditMetricWeights.svelte';
	import StatsCard from './StatsCard.svelte';

	type DBTableRow = AppStats['database']['tables'][number];

	type Props = {
		appStats: AppStats;
	};
	const { appStats }: Props = $props();

	const armiesByTHColumns = [
		{
			key: '',
			component: (row: { townHall: number; count: number }) => {
				return [THWidgetDisplay, { level: row.townHall }];
			},
			width: '65px',
			cellStyle: 'justify-content: center; overflow-y: hidden',
		},
		{ key: 'townHall', label: 'Town Hall', width: '120px' },
		{ key: 'count', label: 'Armies' },
	];

	const dbTableColumns = [
		{ key: 'name', label: 'Table' },
		{ key: 'rows', label: 'Rows (estimate)', render: (row: DBTableRow) => formatNumber(row.rowCount) },
		{ key: 'dataBytes', label: 'Data', render: (row: DBTableRow) => formatBytes(row.dataBytes) },
		{ key: 'indexBytes', label: 'Indexes', render: (row: DBTableRow) => formatBytes(row.indexBytes) },
	];

	const bufferPool = $derived(appStats.database.bufferPool);
	const bufferPoolSizeFormatted = $derived(formatBytes(bufferPool.sizeBytes));
	const bufferPoolDiskReadsFormatted = $derived.by(() => {
		if (!bufferPool.readRequests) {
			return '?';
		}
		// Percentage of reads from disk rather than memory
		const percentage = (bufferPool.reads / bufferPool.readRequests) * 100;
		return `${percentage.toFixed(2)}%`;
	});

	let selectedTHs = $state<number[]>([]);
	const thColumns = [
		{
			key: '',
			component: (row: TownHall) => {
				return [THWidgetDisplay, { level: row.level }];
			},
			width: '65px',
			cellStyle: 'justify-content: center; overflow-y: hidden',
		},
		{ key: 'level' },
		{ key: 'maxBarracks', label: 'Barracks' },
		{ key: 'maxDarkBarracks', label: 'D barracks' },
		{ key: 'maxSpellFactory', label: 'S factory' },
		{ key: 'maxDarkSpellFactory', label: 'D S factory' },
		{ key: 'maxLaboratory', label: 'Lab', width: '60px' },
		{ key: 'maxWorkshop', label: 'Workshop', width: '110px' },
		{ key: 'troopCapacity', label: 'Troops', width: '85px' },
		{ key: 'siegeCapacity', label: 'Sieges', width: '85px' },
		{ key: 'spellCapacity', label: 'Spells', width: '80px' },
	];

	let selectedUnits = $state<number[]>([]);
	const unitColumns = [
		{
			key: '',
			component: (row: Unit) => {
				return [UnitTableDisplay, { name: row.name }];
			},
			width: '65px',
			cellStyle: 'justify-content: center; overflow-y: hidden',
		},
		{ key: 'type', label: 'Type', width: '100px' },
		{ key: 'name', label: 'Name' },
		{ key: 'clashId', label: 'Clash ID', width: '120px' },
		{ key: 'housingSpace', label: 'Housing space', width: '165px' },
		{
			key: 'maxLevel',
			label: 'Max level',
			width: '105px',
			render: (row: Unit) => {
				const levels = row.levels.map((lvl) => lvl.level);
				return Math.max(...levels);
			},
		},
	];
</script>

<section class="stats">
	<div class="table-above">
		<div>
			<h2>App</h2>
			<p class="body">Application stats and config</p>
		</div>
		<div class="actions"></div>
	</div>
	<div class="stats-grid">
		<StatsCard title="Users" value={appStats.totalUsers}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
				<path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
			</svg>
		</StatsCard>
		<StatsCard title="Armies" value={appStats.totalArmies}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
				<path d="M14 2H6c-1.1 0-2 .9-2 2v16c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V8l-6-6zm-1 7V3.5L18.5 9H13z" />
			</svg>
		</StatsCard>
		<StatsCard title="Comments" value={appStats.totalComments}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor">
				<path d="M21.99 4c0-1.1-.89-2-1.99-2H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h14l4 4-.01-18z" />
			</svg>
		</StatsCard>
	</div>
</section>

<section class="announcement">
	<div class="table-above">
		<div>
			<h2>Announcement</h2>
			<p class="body">
				{appStats.announcement ? `Last changed ${formatTime(appStats.announcement.updatedAt)}` : ''}
			</p>
		</div>
		<div class="actions"></div>
	</div>
	<EditAnnouncement announcement={appStats.announcement} />
</section>

<section class="armies-by-th">
	<div class="table-above">
		<div>
			<h2>Armies by Town Hall</h2>
			<p class="body">Army count per town hall level</p>
		</div>
		<div class="actions"></div>
	</div>
	<div class="table-container">
		<Table data={appStats.armiesByTownHall} columns={armiesByTHColumns} defaultSortKey="townHall" selectable />
	</div>
</section>

<section class="town-halls">
	<div class="table-above">
		<div>
			<h2>Town halls ({appStats.townHalls.length})</h2>
			<p class="body">Town hall data</p>
		</div>
		<div class="actions"></div>
	</div>
	<div class="table-container">
		<Table data={appStats.townHalls} columns={thColumns} bind:selectedKeys={selectedTHs} defaultSortKey="level" selectable />
	</div>
</section>

<section class="units">
	<div class="table-above">
		<div>
			<h2>Units ({appStats.units.length})</h2>
			<p class="body">Unit data</p>
		</div>
		<div class="actions"></div>
	</div>
	<div class="table-container">
		<Table data={appStats.units} columns={unitColumns} bind:selectedKeys={selectedUnits} defaultSortKey="type" selectable />
	</div>
</section>

<section class="database">
	<div class="table-above">
		<div>
			<h2>Database ({appStats.database.tables.length} tables)</h2>
			<p class="body">
				NOTE: sizes are before page compression (size on disk is smaller). Buffer pool: {bufferPoolSizeFormatted}, with {bufferPoolDiskReadsFormatted} of reads from
				disk (under 1% is optimal).
			</p>
		</div>
		<div class="actions"></div>
	</div>
	<div class="table-container">
		<Table data={appStats.database.tables} columns={dbTableColumns} defaultSortKey="dataBytes" selectable={false} />
	</div>
</section>

<section class="metric-weights">
	<div class="table-above">
		<div>
			<h2>Metric weights</h2>
			<p class="body">Each multiplies its metric before summing into an army's ranking score</p>
		</div>
		<div class="actions"></div>
	</div>
	<EditMetricWeights weights={appStats.metricWeights} />
</section>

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

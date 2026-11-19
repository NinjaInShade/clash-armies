<script lang="ts">
	import type { ServerStats } from './+page.server';
	import StatsCard from './StatsCard.svelte';

	type Props = {
		serverStats: ServerStats;
	};
	const { serverStats }: Props = $props();
</script>

<section class="stats">
	<div class="table-above">
		<div>
			<h2>Server</h2>
			<p class="body">Physical server stats</p>
		</div>
		<div class="actions"></div>
	</div>
	<div class="stats-grid">
		<StatsCard title="Disk usage" value={`${serverStats.usedDisk}/${serverStats.totalDisk} GB`}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" fill="currentColor">
				<path d="M30.86 8.43A2 2 0 0 0 28.94 7H7.06a2 2 0 0 0-1.93 1.47L2.29 20h31.42Z" />
				<path d="M2 22v7a2 2 0 0 0 2 2h28a2 2 0 0 0 2-2v-7Zm28 5h-4v-2h4Z" />
			</svg>
		</StatsCard>
		<StatsCard title="RAM usage" value={`${serverStats.usedMemory}/${serverStats.totalMemory} GB`}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" fill="currentColor">
				<path
					d="M232 56H24A16 16 0 0 0 8 72v128a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0v-16h16v16a8 8 0 0 0 16 0V72a16 16 0 0 0-16-16m-24 40v48h-64V96Zm-96 0v48H48V96Z"
				/>
			</svg>
		</StatsCard>
	</div>
</section>

<style>
	section {
		padding-bottom: 50px;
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

	.stats-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
		grid-auto-rows: 1fr;
		height: 100%;
		width: 100%;
		gap: 1.5em;
	}
</style>

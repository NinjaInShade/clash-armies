<script lang="ts" module>
	import type { LinkGridItem } from './LinkGrid.svelte';

	export type BrowseSection = { title: string; links: LinkGridItem[] };
</script>

<script lang="ts">
	import LinkGrid from './LinkGrid.svelte';

	type Props = {
		/** Sections without links aren't shown */
		sections: BrowseSection[];
	};
	const { sections }: Props = $props();
</script>

<div class="sections">
	{#each sections as section (section.title)}
		{#if section.links.length}
			<section>
				<h3>{section.title}</h3>
				<LinkGrid links={section.links} />
			</section>
		{/if}
	{/each}
</div>

<style>
	.sections {
		display: flex;
		flex-flow: column nowrap;
		gap: 28px;
		margin-top: 24px;

		& section {
			& h3 {
				text-align: left;
				font-family: 'Poppins', sans-serif;
				font-size: var(--fs);
				line-height: var(--fs);
				font-weight: 600;
				border-bottom: 1px solid var(--grey-550);
				text-transform: uppercase;
				letter-spacing: 1px;
				padding-bottom: 10px;
				margin-bottom: 12px;
			}
		}
	}
</style>

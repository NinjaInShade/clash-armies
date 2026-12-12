<script lang="ts">
	import type { ArmyModel } from '#models/Army.svelte.ts';
	import { getTags } from '#shared/army.ts';

	type Props = {
		model: ArmyModel;
		style?: string;
		tagStyle?: string;
	};
	const { model, style, tagStyle }: Props = $props();

	const tags = $derived(getTags(model));
</script>

{#if tags.length}
	<ul class="tags" {style}>
		{#each tags as tag (tag)}
			<li style={tagStyle} class={tag.colour ?? 'orange'}>
				{#if tag.icon}
					<tag.icon></tag.icon>
				{/if}
				{tag.label}
			</li>
		{/each}
	</ul>
{/if}

<style>
	/* NOTE: OG images have their own copy of the tags' styles (see `#server/og/components/ArmyImage.svelte`), so consider updating them too */
	.tags {
		display: flex;
		flex-flow: row wrap;
		gap: 4px;

		& li {
			display: flex;
			align-items: center;
			text-transform: uppercase;
			white-space: nowrap;
			font-size: 12px;
			line-height: 14px;
			font-weight: 700;
			border-radius: 4px;
			padding: 4px 6px;
			gap: 4px;

			&.orange {
				background-color: #4c4538;
				color: #e0a553;
			}

			&.purple {
				background-color: hsl(270, 30%, 28%);
				color: hsl(270, 70%, 82%);
			}

			& :global(svg) {
				display: block;
				flex-shrink: 0;
			}
		}
	}
</style>

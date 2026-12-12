<svelte:options css="injected" />

<script lang="ts">
	import type { ArmyModel, LiveMetaArmyStats } from '#models/Army.svelte.ts';
	import { getCommunityTags } from '#shared/army.ts';
	import { hasImage, imageSrc } from '../assets.ts';
	import ArmyPanel from './ArmyPanel.svelte';
	import BattleStats from './BattleStats.svelte';
	import Frame, { CONTENT_HEIGHT, CONTENT_WIDTH } from './Frame.svelte';

	type Props = {
		model: ArmyModel;
		/** For API armies */
		liveMeta: LiveMetaArmyStats | null;
	};
	const { model, liveMeta }: Props = $props();

	const HEADER_HEIGHT = 96;
	const HEADER_GAP = 20;
	const TOWN_HALL_SIZE = 96;
	const TITLE_WIDTH = CONTENT_WIDTH - TOWN_HALL_SIZE - HEADER_GAP;
	const BODY_GAP = 24;
	const BODY_HEIGHT = CONTENT_HEIGHT - HEADER_HEIGHT - BODY_GAP;
	const STATS_WIDTH = 300;
	const PANEL_GAP = 20;

	const stats = $derived(liveMeta && liveMeta.battles > 0 ? liveMeta : null);
	const listed = $derived(liveMeta?.status === 'listed' && liveMeta.rank !== null && liveMeta.rank <= liveMeta.maxListSize);
	const name = $derived(model.name ?? 'Untitled army');
	// One line, smaller for longer names, cut off past what fits
	const titleSize = $derived([52, 44, 38].find((size) => name.length * size * 0.65 <= TITLE_WIDTH) ?? 38);
	// Just the first few, to fit (as best as we can, some are more characters, some are less)
	const tags = $derived(model.source === 'user' ? getCommunityTags(model).slice(0, 4) : []);
	const townHall = $derived(String(model.townHall));
</script>

<Frame>
	<div class="army" style:gap="{BODY_GAP}px">
		<div class="header" style:height="{HEADER_HEIGHT}px" style:gap="{HEADER_GAP}px">
			{#if hasImage('townHalls', townHall)}
				<img src={imageSrc('townHalls', townHall)} width={TOWN_HALL_SIZE} height={TOWN_HALL_SIZE} alt="" />
			{/if}
			<div class="heading">
				<div class="title clash" style:font-size="{titleSize}px" style:max-width="{TITLE_WIDTH}px">{name}</div>
				<div class="subtitle">
					{#if liveMeta}
						<div class="highlight">Live Meta · TH{liveMeta.townHall}{listed ? ` · #${liveMeta.rank}` : ''}</div>
					{:else}
						<div class="author">
							<div>Shared by</div>
							<div class="highlight">@{model.username ?? 'unknown'}</div>
						</div>
					{/if}
					{#if tags.length}
						<div class="tags">
							{#each tags as tag (tag.label)}
								<div class="tag">{tag.label}</div>
							{/each}
						</div>
					{/if}
				</div>
			</div>
		</div>
		<div class="body" style:height="{BODY_HEIGHT}px" style:gap="{PANEL_GAP}px">
			<ArmyPanel {model} width={stats ? CONTENT_WIDTH - STATS_WIDTH - PANEL_GAP : CONTENT_WIDTH} height={BODY_HEIGHT} />
			{#if stats}
				<BattleStats {stats} width={STATS_WIDTH} />
			{/if}
		</div>
	</div>
</Frame>

<style>
	.army {
		display: flex;
		flex-direction: column;

		& .header {
			display: flex;
			align-items: center;
		}

		& .heading {
			display: flex;
			flex-direction: column;
			flex: 1;
			gap: 2px;
			min-width: 0;
		}

		& .title {
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		& .subtitle {
			display: flex;
			align-items: center;
			gap: 16px;
			font-size: 24px;

			& .highlight {
				color: var(--primary-400);
				font-weight: 700;
			}

			& .author {
				display: flex;
				gap: 7px;
			}

			& .tags {
				display: flex;
				gap: 6px;
				margin-left: auto;

				& .tag {
					padding: 4px 8px;
					border-radius: 5px;
					background-color: #4c4538;
					color: #e0a553;
					font-size: 16px;
					font-weight: 700;
					text-transform: uppercase;
				}
			}
		}

		& .body {
			display: flex;
		}
	}
</style>

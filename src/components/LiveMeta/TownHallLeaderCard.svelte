<script lang="ts">
	import { getContext } from 'svelte';
	import { thImgURL } from '#client/assets.ts';
	import { ARMY_PAGES } from '#client/pages.ts';
	import ArmyCardExtraUnits from '#components/ArmyCardExtraUnits.svelte';
	import OpenInGameButton from '#components/OpenInGameButton.svelte';
	import ShareButton from '#components/ShareButton.svelte';
	import Sparkline from '#components/Sparkline.svelte';
	import UnitsList from '#components/UnitsList.svelte';
	import VideoGuidesCount from '#components/VideoGuidesCount.svelte';
	import { ArmyModel } from '#models/Army.svelte.ts';
	import type { TownHallLeader } from '#server/api/LiveMetaAPI.ts';
	import { formatCount } from '#shared/format.ts';
	import type { AppState } from '#types';
	import ThreeStarRate from './ThreeStarRate.svelte';

	type Props = {
		leader: TownHallLeader;
	};
	const { leader }: Props = $props();

	const app = getContext<AppState>('app');

	const army = $derived(leader.army);
	const model = $derived(new ArmyModel(app.gameData, army));
	const townHallPage = $derived(ARMY_PAGES.meta.townHall(army.townHall).navOptions.href);
</script>

{#snippet extraUnits()}
	<ArmyCardExtraUnits {model} />
{/snippet}

{#snippet sameTownHall()}
	<span class="same-town-hall" title="3-star rate against TH{army.townHall} bases only, as the rate above also counts higher town halls">
		<strong>{Math.round(army.listingStats.sameTownHallThreeStarRate! * 100)}%</strong> vs TH{army.townHall}
	</span>
{/snippet}

<article class="town-hall-leader-card">
	<header>
		<a class="town-hall" href={townHallPage} title="Town hall {army.townHall} meta">
			<img src={thImgURL(army.townHall, 'small')} alt="Town hall {army.townHall}" />
		</a>
		<div class="title">
			<a href="/armies/{army.id}">
				<h3>{army.name}</h3>
			</a>
			<ul class="tags">
				<li>TH{army.townHall}</li>
				<li>{formatCount(army.listingStats.battles, 'battle')}</li>
				<li>{formatCount(army.listingStats.players, 'player')}</li>
			</ul>
		</div>
	</header>

	<div class="stats">
		<ThreeStarRate
			rate={army.listingStats.threeStarRate}
			average={army.listingStats.townHallThreeStarRate}
			aside={army.listingStats.sameTownHallThreeStarRate === null ? undefined : sameTownHall}
		/>
		<Sparkline values={leader.dailyUsage} label="Usage, last {leader.dailyUsage.length} days" --sparkline-width="160px" --sparkline-max-height="96px" />
	</div>

	<a class="units" href="/armies/{army.id}">
		<UnitsList {model} {extraUnits} housedIn="armyCamp" display="block" />
	</a>

	<footer>
		<VideoGuidesCount {model} />
		<a class="utility-btn regular" href={townHallPage}>See all TH{army.townHall}</a>
		<ShareButton {model} />
		<OpenInGameButton {model} />
	</footer>
</article>

<style>
	.town-hall-leader-card {
		--unit-size: 48px;
		--hero-width: 48px;
		--hero-height: 64px;
		--unit-amount-size: 13px;
		--unit-lvl-size: 12px;
		--bottom-padding: 0;
		--divider: 1px dashed var(--grey-500);

		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
		grid-template-areas: 'head units' 'stats units' 'foot foot';
		grid-template-rows: auto 1fr auto;
		min-width: 0;
		background-color: var(--grey-800);
		border: var(--divider);
		border-radius: 8px;
		overflow: hidden;

		& :global(.units-list:not(.removable) li button) {
			cursor: pointer;
		}

		& header {
			grid-area: head;
			display: flex;
			align-items: flex-start;
			gap: 6px;
			padding: 14px 16px 0 12px;
		}

		& .town-hall {
			display: flex;
			justify-content: center;
			flex-shrink: 0;
			width: 48px;

			& img {
				height: 46px;
				width: auto;
				filter: drop-shadow(0 3px 5px hsla(0, 0%, 0%, 0.35));
			}
		}

		& .title {
			display: flex;
			flex-flow: column nowrap;
			gap: 6px;
			flex: 1;
			min-width: 0;

			& a {
				max-width: 100%;
			}

			& h3 {
				color: var(--primary-400);
				font-size: 18px;
				line-height: 20px;
				overflow: hidden;
				white-space: nowrap;
				text-overflow: ellipsis;
			}
		}

		& .tags {
			display: flex;
			flex-flow: row wrap;
			gap: 4px;

			& li {
				padding: 3px 6px;
				border-radius: 4px;
				background-color: #4c4538;
				color: #e0a553;
				font-size: 11px;
				line-height: 13px;
				font-weight: 700;
				text-transform: uppercase;
				white-space: nowrap;
			}
		}

		& .stats {
			grid-area: stats;
			display: flex;
			align-items: flex-end;
			justify-content: space-between;
			gap: 20px;
			padding: 24px 16px 14px;

			/* Uses the room the sparkline leaves, and never less than its captions need (the sparkline gives way instead) */
			& :global(.three-star-rate) {
				flex: 1 0 auto;
				max-width: 180px;
			}

			& :global(.sparkline) {
				align-self: stretch;
				min-width: 0;
			}
		}

		& .same-town-hall {
			color: var(--grey-400);
			font-size: 12px;
			line-height: 14px;
			font-weight: 600;
			white-space: nowrap;

			& strong {
				color: var(--grey-100);
				font-size: 13px;
				font-weight: 700;
			}
		}

		& .units {
			grid-area: units;
			display: flex;
			align-items: center;
			padding: 16px 20px;
			border-left: var(--divider);

			& :global(.units-list) {
				border: none;
				padding: 0;
			}
		}

		& footer {
			grid-area: foot;
			display: flex;
			justify-content: flex-end;
			align-items: center;
			gap: 8px;
			padding: 12px 16px;
			border-top: var(--divider);

			& :global(.video-guides-count) {
				margin-right: auto;
			}
		}

		@media (max-width: 800px) {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas: 'head' 'stats' 'units' 'foot';

			& .units {
				border-left: none;
				border-top: var(--divider);
			}
		}
	}
</style>

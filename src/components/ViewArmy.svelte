<script lang="ts">
	import { getContext, untrack } from 'svelte';
	import IconYoutube from '#assets/icons/youtube-coloured.png';
	import ImgArmyCamp from '#assets/ui/army-camp.webp';
	import ImgBBDuel from '#assets/ui/bb-duel.webp';
	import ImgClanCastle from '#assets/ui/clan-castle.webp';
	import ImgLegends from '#assets/ui/legends.webp';
	import ImgSpells from '#assets/ui/spells.webp';
	import { bannerImgURL, thImgURL, heroImgURL } from '#client/assets.ts';
	import LiveMetaChoices from '#components/LiveMeta/LiveMetaChoices.svelte';
	import LiveMetaStats from '#components/LiveMeta/LiveMetaStats.svelte';
	import RenameApiArmy from '#components/LiveMeta/RenameApiArmy.svelte';
	import { ArmyModel, type Army, type LiveMetaArmyStats } from '#models/Army.svelte.ts';
	import type { VideoGuide } from '#server/api/VideoGuidesAPI.ts';
	import { formatDate } from '#shared/format.ts';
	import { YOUTUBE_URL_REGEX } from '#shared/utils.ts';
	import type { AppState } from '#types';
	import CtxMenu from './ArmyActionsMenu.svelte';
	import ArmyTags from './ArmyTags.svelte';
	import Button from './Button.svelte';
	import CommentsCount from './CommentsCount.svelte';
	import CommentsList from './CommentsList.svelte';
	import GuideView from './GuideView.svelte';
	import HeroDisplayFull from './HeroDisplayFull.svelte';
	import InfoTooltip from './InfoTooltip.svelte';
	import OpenInGameButton from './OpenInGameButton.svelte';
	import AddComment from './SaveComment.svelte';
	import ShareButton from './ShareButton.svelte';
	import UnitsList from './UnitsList.svelte';
	import UnitTotals from './UnitTotals.svelte';
	import VideoGuides from './VideoGuides.svelte';
	import Votes from './Votes.svelte';

	type Props = {
		army: Army;
		/**
		 * Stats for API armies.
		 *
		 * If passed, switches to the live meta layout
		 */
		liveMeta?: LiveMetaArmyStats | null;
		/** Which option of each live meta choice the army uses, by choice key */
		liveMetaArmyOptions?: Record<string, string[]> | null;
		/** YouTube videos with an army like this one */
		videoGuides?: VideoGuide[];
	};
	const { army, liveMeta = null, liveMetaArmyOptions = null, videoGuides = [] }: Props = $props();

	const app = getContext<AppState>('app');
	const model = $derived.by(() => {
		void army;
		return untrack(() => new ArmyModel(app.gameData, army));
	});

	const stats = $derived(model.getStats());
	const heroes = $derived(app.gameData.index.heroes.names.filter((hero) => model.hasHero(hero)));

	const editable = $derived(app.user && model.source === 'user' && (app.user.id === model.createdBy || app.user.hasRoles('admin')));
	const showRename = $derived(liveMeta && app.user?.hasRoles('admin'));

	// Listed again after being retired
	const isReturning = $derived.by(() => {
		if (!liveMeta || liveMeta.status !== 'listed' || !liveMeta.firstListedAt) {
			return false;
		}
		return liveMeta.firstListedAt < liveMeta.statusChangedAt;
	});
	const statusNote = $derived.by(() => {
		if (!liveMeta) {
			return null;
		}
		if (liveMeta.status === 'retired') {
			return `Left the live meta on ${formatDate(liveMeta.statusChangedAt)}`;
		}
		if (liveMeta.status === 'listed' && (liveMeta.rank === null || liveMeta.rank > liveMeta.maxListSize)) {
			return `Outside the top ${liveMeta.maxListSize} right now`;
		}
		if (isReturning) {
			return `Back in the meta since ${formatDate(liveMeta.statusChangedAt)}`;
		}
		return null;
	});
	const hasEarlierComments = $derived(isReturning && army.comments.some((comment) => new Date(comment.createdTime) < liveMeta!.statusChangedAt));

	let menuBtn = $state<HTMLButtonElement>();
	let menuOpen = $state(false);

	function getYoutubeEmbedSrc(url: string) {
		const match = url.match(YOUTUBE_URL_REGEX);
		const videoId = match?.[1] ?? match?.[2] ?? match?.[3];
		if (!videoId) {
			return null;
		}
		return `https://www.youtube.com/embed/${videoId}`;
	}

	function toggleContextMenu() {
		menuOpen = !menuOpen;
	}
</script>

<svelte:head>
	<title>ClashArmies • {model.name} • TH{model.townHall} {stats.type} army attack strategy</title>
</svelte:head>

<section class="banner">
	<picture>
		<source srcset={bannerImgURL(model.banner)} media="(max-width: 900px)" />
		<img class="banner-img" src={bannerImgURL(model.banner, 'large')} alt="Clash of clans banner artwork" />
	</picture>
	<div class="banner-overlay"></div>
	<div class="banner-content">
		<div class="left">
			<div class="title-container">
				<img src={thImgURL(model.townHall)} alt="Town hall {model.townHall}" class="town-hall" />
				<h1>{model.name}</h1>
			</div>
			{#if liveMeta}
				{@const listed = liveMeta.status === 'listed' && liveMeta.rank !== null && liveMeta.rank <= liveMeta.maxListSize}
				<p class="author">
					<a href="/meta/town-hall-{liveMeta.townHall}">Live Meta · TH{liveMeta.townHall} {listed ? ` · #${liveMeta.rank}` : ''}</a>
				</p>
				{#if statusNote}
					<p class="status-note">{statusNote}</p>
				{/if}
			{:else if model.source === 'user'}
				<p class="author">Assembled by <a href="/users/{model.username}">@{model.username}</a></p>
			{/if}
			{#if model.source === 'user'}
				<ArmyTags {model} tagStyle="padding: 6px" style="margin-top: 10px" />
			{/if}
		</div>
		{#if editable || showRename}
			<div class="right">
				{#if editable}
					<Button asLink href="/armies/edit/{model.id}">Edit</Button>
				{/if}
				{#if showRename}
					<Button onClick={() => app.openModal(RenameApiArmy, { armyId: model.id!, name: model.name ?? '' })}>Rename</Button>
				{/if}
			</div>
		{/if}
	</div>
</section>

{#if liveMeta}
	<section class="dashed dashed-section">
		<header>
			<h2 class="dashed dashed-title">
				<img src={ImgLegends} alt="Legend league badge" />
				Battle stats
			</h2>
		</header>
		<div>
			<LiveMetaStats stats={liveMeta} />
		</div>
	</section>
{/if}

<section class="dashed dashed-section units">
	<header>
		<h2 class="dashed dashed-title">
			<img src={ImgArmyCamp} alt="Clash of clans army camp" />
			Army camp
		</h2>
		<UnitTotals {model} housedIn="armyCamp" />
	</header>
	<div class="units-list">
		<UnitsList {model} housedIn="armyCamp" />
	</div>
</section>

{#if model.ccUnits.length}
	<section class="dashed dashed-section units">
		<header>
			<h2 class="dashed dashed-title">
				<img src={ImgClanCastle} alt="Clash of clans clan castle" />
				Clan castle
			</h2>
			<UnitTotals {model} housedIn="clanCastle" />
		</header>
		<div class="units-list">
			<UnitsList {model} housedIn="clanCastle" />
		</div>
	</section>
{/if}

{#if heroes.length}
	<section class="dashed dashed-section units heroes">
		<header>
			<h2 class="dashed dashed-title">
				<img src={heroImgURL('Barbarian King')} alt="Clash of clans barbarian king hero" />
				Heroes
			</h2>
		</header>
		<div class="heroes-list">
			{#each app.gameData.index.heroes.names as hero (hero)}
				{#if model.hasHero(hero)}
					<HeroDisplayFull {hero} {model} />
				{/if}
			{/each}
		</div>
	</section>
{/if}

{#if videoGuides.length}
	<section class="dashed dashed-section" id="video-guides">
		<header>
			<h2 class="dashed dashed-title">
				<img src={IconYoutube} alt="Youtube icon" class="youtube-icon" />
				Video guides
			</h2>
		</header>
		<div>
			<VideoGuides guides={videoGuides} armyId={army.id} />
		</div>
	</section>
{/if}

{#if liveMeta && liveMeta.battles > 0}
	<section class="dashed dashed-section">
		<header>
			<h2 class="dashed dashed-title">
				<img src={ImgSpells} alt="Clash of clans spells" />
				Choices
				<InfoTooltip label="About choices" iconStyle="margin-left: -5px" --tooltip-icon-size="14px" --tooltip-min-size="450px">
					What top players use for each part, across all its versions. How often, and how often it gets 3 stars. Each part's pick is judged on its own (the most
					used, unless another clearly does better). Parts often go together, so the army above is the real battle matching the most picks.
				</InfoTooltip>
			</h2>
		</header>
		<div>
			<LiveMetaChoices stats={liveMeta} armyOptions={liveMetaArmyOptions} />
		</div>
	</section>
{/if}

{#if model.guide}
	<section class="dashed dashed-section guide">
		<header>
			<h2 class="dashed dashed-title">
				<img src={ImgBBDuel} alt="Clash of clans builder base swords" />
				Guide
			</h2>
		</header>
		{#if model.guide.textContent}
			<div class="guide-editor-container">
				<GuideView text={model.guide.textContent} />
			</div>
		{/if}
		{#if model.guide.youtubeUrl}
			<div class="guide-youtube-container">
				<h2 class="dashed-title">
					<img src={IconYoutube} alt="Youtube icon" />
					Video guide
				</h2>
				<iframe
					src={getYoutubeEmbedSrc(model.guide.youtubeUrl)}
					allowfullscreen={true}
					autoplay={false}
					disablekbcontrols={false}
					enableiframeapi={false}
					endtime="0"
					ivloadpolicy="0"
					loop={false}
					modestbranding={false}
					origin=""
					playlist=""
					start="0"
					title="Army video guide"
				></iframe>
			</div>
		{/if}
	</section>
{/if}

<div class="toolbar">
	<div>
		<Votes {model} size="large" />
		<CommentsCount {model} size="large" />
	</div>
	<div>
		<ShareButton {model} size="large" />
		<OpenInGameButton {model} size="large" />
		<button class="utility-btn large" aria-label="context-menu" bind:this={menuBtn} onclick={toggleContextMenu}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 5 16">
				<path
					d="M2.28571 16C3.54808 16 4.57143 14.9767 4.57143 13.7143C4.57143 12.4519 3.54808 11.4286 2.28571 11.4286C1.02335 11.4286 0 12.4519 0 13.7143C0 14.9767 1.02335 16 2.28571 16Z"
					fill="currentColor"
				/>
				<path
					d="M2.28571 10.2856C3.54808 10.2856 4.57143 9.2623 4.57143 7.99994C4.57143 6.73758 3.54808 5.71423 2.28571 5.71423C1.02335 5.71423 0 6.73758 0 7.99994C0 9.2623 1.02335 10.2856 2.28571 10.2856Z"
					fill="currentColor"
				/>
				<path
					d="M2.28571 4.57141C3.54808 4.57141 4.57143 3.54806 4.57143 2.2857C4.57143 1.02334 3.54808 0 2.28571 0C1.02335 0 0 1.02334 0 2.2857C0 3.54806 1.02335 4.57141 2.28571 4.57141Z"
					fill="currentColor"
				/>
			</svg>
		</button>
	</div>
</div>

<div class="comments-feed" class:has-comments={model.commentsCount > 0} id="comments">
	{#if hasEarlierComments && liveMeta}
		<p class="earlier-comments">
			Earlier comments are from before {formatDate(liveMeta.statusChangedAt)} and may be about an older version or game balance.
		</p>
	{/if}
	<CommentsList {model} comments={model.structuredComments} />

	<div class="add-comment">
		<AddComment {model} />
	</div>
</div>

<CtxMenu bind:menuOpen bind:menuBtnRef={menuBtn} {model} hideViewArmyLink />

<style>
	.banner {
		overflow: hidden;
		position: relative;
		border-radius: 8px;
		width: 100%;

		& .banner-img {
			display: block;
			object-fit: cover;
			aspect-ratio: 1920 / 800;
			max-height: 350px;
			height: 100%;
			width: 100%;

			@media (max-width: 650px) {
				height: 350px;
			}
		}

		& .banner-overlay {
			position: absolute;
			background: hsla(0, 0%, 0%, 0.5);
			background: linear-gradient(0deg, hsla(0, 0%, 0%, 0.95) 0%, hsla(0, 0%, 0%, 0.65) 50%, hsla(0, 0%, 0%, 0) 100%);
			height: 100%;
			width: 100%;
			left: 0;
			top: 0;
		}

		& .banner-content {
			display: flex;
			justify-content: space-between;
			align-items: flex-end;
			padding: 24px;
			position: absolute;
			width: 100%;
			bottom: 0;
			left: 0;

			& .title-container {
				display: flex;
				flex-flow: column nowrap;
				align-items: flex-start;
				gap: 0.4em;

				& h1 {
					font-size: var(--h2-lg);
					line-height: var(--h2-lg-lh);
				}
			}

			& .status-note {
				margin-top: 2px;
				font-weight: 500;
				color: var(--grey-400);
				font-size: var(--fs-sm);
			}

			& .author {
				color: var(--grey-100);
				font-weight: 500;

				@media (max-width: 850px) {
					margin-top: 4px;
				}
			}

			& .left {
				& .town-hall {
					flex-shrink: 0;
					max-height: 60px;
					width: auto;

					@media (max-width: 850px) {
						max-height: 48px;
					}
				}

				& h1 {
					color: var(--grey-100);
					max-width: 500px;
				}

				& .author {
					font-size: var(--fs);
					line-height: var(--fs-lh);
				}

				& .author a {
					color: var(--primary-400);
					font-weight: 700;

					&:hover {
						text-decoration: underline;
					}
				}
			}

			& .right {
				display: flex;
				flex-flow: row wrap;
				align-items: center;
				gap: 8px;

				&:empty {
					display: none;
				}
			}

			@media (max-width: 650px) {
				flex-flow: column nowrap;
				align-items: flex-start;
				padding: 20px 16px;
				gap: 12px;
			}
		}
	}

	.dashed {
		background-color: var(--grey-800);
		border: 1px dashed var(--grey-500);
		border-radius: 8px;
	}

	.dashed-section {
		margin-top: 28px;

		& header {
			display: flex;
			justify-content: space-between;
			align-items: center;

			@media (max-width: 550px) {
				display: inline-flex;
				flex-flow: column nowrap;

				& > * {
					width: 100%;
				}

				/* Global CSS because svelte doesn't recognize it otherwise */
				& :global(.dashed-title:has(+ *)) {
					padding-bottom: 0;
					margin-bottom: 0;
					border-bottom: none;
				}
			}
		}

		> :first-child {
			margin-top: -12px;
			margin-bottom: 16px;
		}

		> :last-child {
			padding-bottom: 24px;
		}

		> * {
			padding-left: 24px;
			padding-right: 24px;

			&:not(:first-child) {
				padding-left: 28px;
				padding-right: 28px;
			}
		}

		@media (max-width: 550px) {
			> * {
				padding-left: 16px;
				padding-right: 16px;

				&:not(:first-child) {
					padding-left: 20px;
					padding-right: 20px;
				}
			}
		}
	}

	.dashed-title {
		display: inline-flex;
		align-items: center;
		gap: 0.5em;
		font-family: 'Poppins', sans-serif;
		font-size: var(--fs);
		line-height: var(--fs-lh);
		color: var(--grey-100);
		font-weight: bold;
		letter-spacing: 2px;
		text-transform: uppercase;
		border-radius: 4px;
		padding: 6px 8px;

		& img {
			flex-shrink: 0;
			max-height: 24px;
			height: 100%;
			width: auto;
		}
	}

	.units {
		--unit-size: 70px;
		--unit-amount-size: 16px;
		--unit-lvl-size: 13px;
		--bottom-padding: 0;

		& :global(.totals) {
			background-color: var(--grey-800);
			border: 1px dashed var(--grey-500);
			border-radius: 8px;

			@media (max-width: 550px) {
				padding-top: 12px;
				border-radius: 0;
				border-top: none;
				width: 100%;
			}
		}

		@media (max-width: 850px) {
			--unit-size: 60px;
			--unit-amount-size: 14px;
			--unit-lvl-size: 11px;
		}

		@media (max-width: 400px) {
			--unit-amount-size: 13px;
			--unit-lvl-size: 10.5px;
		}
	}

	.heroes-list {
		--hero-height: 112px;
		--unit-size: 54px;
		display: flex;
		justify-content: flex-start;
		align-items: flex-start;
		flex-wrap: wrap;
		column-gap: 32px;
		row-gap: 24px;

		@media (max-width: 1000px) {
			display: grid;
			grid-template-columns: repeat(2, auto);
		}

		@media (max-width: 850px) {
			--hero-height: 100px;
			--unit-size: 48px;
			column-gap: 24px;
		}

		@media (max-width: 500px) {
			grid-template-columns: repeat(1, auto);
			row-gap: 16px;
		}
	}

	.dashed-title .youtube-icon {
		max-height: 18px;
	}

	.guide {
		& .guide-editor-container {
			padding-bottom: 24px;
		}

		& .guide-youtube-container {
			display: flex;
			flex-flow: column nowrap;

			& .dashed-title {
				padding: 0;
				margin-bottom: 16px;

				& img {
					max-height: 18px;
				}
			}

			& iframe {
				max-width: 800px;
				aspect-ratio: 16 / 9;
				width: 100%;
			}
		}

		&:has(.guide-editor-container) .guide-youtube-container {
			border-top: 1px dashed var(--grey-500);
			padding-top: 16px;
		}
	}

	.toolbar {
		--bg-clr: var(--grey-800);

		display: flex;
		flex-flow: row wrap;
		justify-content: space-between;
		border-radius: 8px;
		margin-top: 24px;
		gap: 0.25em;

		& > div {
			display: flex;
			flex-flow: row wrap;
			gap: 0.25em;
		}
	}

	.comments-feed {
		margin-top: 10px;

		& .earlier-comments {
			color: var(--grey-400);
			font-size: var(--fs-sm);
			border-bottom: 1px dashed var(--grey-500);
			padding-bottom: 8px;
			margin-bottom: 10px;
		}

		&.has-comments {
			& .add-comment {
				margin-top: 10px;
			}
		}
	}
</style>

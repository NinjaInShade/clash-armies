<script lang="ts">
	import ImgPekka from '#assets/ui/pekka.webp';
	import { thImgURL } from '#client/assets.ts';

	type Props = {
		townHall: number;
	};
	const { townHall }: Props = $props();
</script>

<article class="town-hall-leader-empty-card">
	<header>
		<div class="town-hall">
			<img src={thImgURL(townHall, 'small')} alt="Town hall {townHall}" />
		</div>
		<div class="title">
			<h3>Town Hall {townHall}</h3>
			<ul class="tags">
				<li>TH{townHall}</li>
				<li>Collecting data</li>
			</ul>
		</div>
	</header>

	<div class="message">
		<h4>Not enough data yet warrior!</h4>
		<p>Still collecting top player battles for town hall {townHall}. The best armies will start showing up soon. Check back later!</p>
	</div>

	<div class="art">
		<img src={ImgPekka} alt="" width="640" height="453" loading="lazy" />
	</div>
</article>

<style>
	.town-hall-leader-empty-card {
		--divider: 1px dashed var(--grey-500);

		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
		grid-template-areas: 'head art' 'msg art';
		grid-template-rows: auto 1fr;
		min-width: 0;
		background-color: var(--grey-800);
		border: var(--divider);
		border-radius: 8px;
		overflow: hidden;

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

			& h3 {
				color: var(--grey-100);
				font-size: 18px;
				line-height: 20px;
			}
		}

		& .tags {
			display: flex;
			flex-flow: row wrap;
			gap: 4px;

			& li {
				padding: 3px 6px;
				border-radius: 4px;
				background-color: var(--grey-600);
				color: var(--grey-300);
				font-size: 11px;
				line-height: 13px;
				font-weight: 700;
				text-transform: uppercase;
				white-space: nowrap;
			}
		}

		& .message {
			grid-area: msg;
			display: flex;
			flex-flow: column nowrap;
			justify-content: flex-end;
			gap: 4px;
			padding: 14px 16px;

			& h4 {
				color: var(--grey-100);
				font-size: 16px;
				line-height: 20px;
				font-weight: 600;
			}

			& p {
				max-width: 420px;
				color: var(--grey-400);
				font-size: 14px;
				line-height: 20px;
			}
		}

		& .art {
			grid-area: art;
			display: flex;
			align-items: center;
			justify-content: center;
			padding: 16px 20px;
			border-left: var(--divider);

			& img {
				width: auto;
				max-width: 100%;
				height: 170px;
				object-fit: contain;
				opacity: 0.85;
			}
		}

		@media (max-width: 800px) {
			grid-template-columns: minmax(0, 1fr);
			grid-template-areas: 'head' 'msg';

			& .art {
				display: none;
			}
		}
	}
</style>

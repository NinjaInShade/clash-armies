<svelte:options css="injected" />

<script lang="ts" module>
	import { OG_HEIGHT, OG_WIDTH } from '../render.ts';

	const PADDING_X = 48;
	const PADDING_Y = 40;
	/** Of the logo row, and the gap under it */
	const LOGO_HEIGHT = 40;
	const LOGO_GAP = 22;

	/** Size of what's under the logo row */
	export const CONTENT_WIDTH = OG_WIDTH - PADDING_X * 2;
	export const CONTENT_HEIGHT = OG_HEIGHT - PADDING_Y * 2 - LOGO_HEIGHT - LOGO_GAP;
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { imageSrc } from '../assets.ts';
	import LavaBackground from './LavaBackground.svelte';

	type Props = { children: Snippet };
	const { children }: Props = $props();
</script>

<div class="frame" style:width="{OG_WIDTH}px" style:height="{OG_HEIGHT}px">
	<LavaBackground />

	<div class="content" style:padding="{PADDING_Y}px {PADDING_X}px" style:gap="{LOGO_GAP}px">
		<div class="top" style:height="{LOGO_HEIGHT}px">
			<div class="logo clash">
				<img src={imageSrc('ui', 'swords')} width="45" height="38" alt="" />
				<div class="name">
					<div>Clash</div>
					<div class="primary">Armies</div>
				</div>
			</div>
			<div class="domain">clasharmies.com</div>
		</div>

		{@render children()}
	</div>
</div>

<style>
	.frame {
		position: relative;

		& .content {
			position: relative;
			display: flex;
			flex-direction: column;
			width: 100%;
			height: 100%;
		}

		& .top {
			display: flex;
			align-items: center;
			justify-content: space-between;
			flex-shrink: 0;

			& .logo {
				display: flex;
				align-items: center;
				gap: 8px;
				font-size: 30px;

				/* Optical alignment */
				& img {
					position: relative;
					bottom: 0.075em;
				}

				/* One word */
				& .name {
					display: flex;
				}

				& .primary {
					color: var(--primary-400);
				}
			}

			& .domain {
				color: var(--grey-300);
				font-size: 22px;
				font-weight: 700;
			}
		}
	}
</style>

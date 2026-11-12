<script lang="ts" module>
	/** What a link card shows, e.g. a page's `navOptions` (see `ARMY_PAGES`) */
	export type LinkGridItem = { title: string; description: string; img: string; imgAlt: string; href: string };
</script>

<script lang="ts">
	type Props = {
		links: LinkGridItem[];
	};
	const { links }: Props = $props();
</script>

<ul class="links">
	{#each links as navOptions (navOptions.href)}
		<li>
			<a class="link-card" href={navOptions.href}>
				<div class="img-container">
					<img src={navOptions.img} alt={navOptions.imgAlt} />
				</div>
				<div>
					<b class="title">
						<span class="title-text">{navOptions.title}</span>
						<svg class="arrow" viewBox="0 0 10 9" xmlns="http://www.w3.org/2000/svg">
							<path d="M1 4.5H9M9 4.5L5.8 1.5M9 4.5L5.8 7.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
						</svg>
					</b>
					<p class="description">{navOptions.description}</p>
				</div>
			</a>
		</li>
	{/each}
</ul>

<style>
	.links {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
		gap: 10px;

		& .link-card {
			display: flex;
			align-items: center;
			border-radius: 6px;
			background-color: var(--grey-850);
			gap: 10px;
			padding: 12px;

			& .img-container {
				display: flex;
				justify-content: center;
				align-items: center;
				min-width: 45px;
				min-height: 45px;
				width: 45px;
				height: 45px;

				& img {
					height: 100%;
					width: auto;
				}
			}

			& .title,
			& .description {
				font-size: var(--fs);
				line-height: var(--fs-lh);
			}

			& .title {
				display: flex;
				align-items: center;
				color: var(--grey-100);
				font-weight: 600;
				gap: 4px;

				& .title-text {
					max-width: 18ch;
					text-overflow: ellipsis;
					overflow: hidden;
					white-space: nowrap;
				}

				& .arrow {
					height: 10px;
					width: auto;

					display: inline-block;
					transform: scale(0.6);
					opacity: 0;
					transition:
						transform 0.1s ease,
						opacity 0.1s ease;
					transform-origin: center;
				}
			}

			& .description {
				white-space: nowrap;
				transition: 0.1s color ease;
				color: var(--grey-400);
			}

			&:hover {
				& .title {
					.arrow {
						transform: scale(1);
						opacity: 1;
					}
				}

				& .description {
					color: var(--grey-100);
				}
			}
		}
	}

	@media (max-width: 600px) {
		.links {
			grid-template-columns: repeat(auto-fill, minmax(var(--mobile-col-width, 250px), 1fr));
		}
	}
</style>

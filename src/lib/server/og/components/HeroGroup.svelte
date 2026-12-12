<svelte:options css="injected" />

<script lang="ts" module>
	import type { ArmyModel } from '#models/Army.svelte.ts';

	/** Whether an army's heroes show a pet (slot), based on whether their town hall can have pets */
	export function canHavePets(model: ArmyModel) {
		return model.thData.maxPetHouse !== null;
	}
</script>

<script lang="ts">
	import { hasImage, imageSrc } from '../assets.ts';
	import { heroIconSize } from '../layout.ts';

	type Props = { model: ArmyModel; hero: string; size: number };
	const { model, hero, size }: Props = $props();

	const iconSize = $derived(heroIconSize(size));
	const equipment = $derived(model.equipment.filter((eq) => eq.info.hero === hero && hasImage('equipment', eq.info.name)));
	const pet = $derived(model.pets.find((pet) => pet.hero === hero && hasImage('pets', pet.info.name)));
</script>

<div class="group">
	<div class="hero" style:width="{size}px" style:height="{size}px">
		{#if hasImage('heroes', hero)}
			<img src={imageSrc('heroes', hero)} width={size} height={size} alt="" />
		{/if}
	</div>
	<div class="column" style:width="{iconSize}px">
		{#each { length: 2 }, index (index)}
			{@const eq = equipment[index]}
			{#if eq}
				<div class="icon equipment {eq.info.rarity}" style:width="{iconSize}px" style:height="{iconSize}px">
					<img src={imageSrc('equipment', eq.info.name)} width={iconSize} height={iconSize} alt="" />
				</div>
			{:else}
				<div class="icon placeholder" style:width="{iconSize}px" style:height="{iconSize}px"></div>
			{/if}
		{/each}
	</div>
	{#if canHavePets(model)}
		<div class="column" style:width="{iconSize}px">
			{#if pet}
				<div class="icon pet" style:width="{iconSize}px" style:height="{iconSize}px">
					<img src={imageSrc('pets', pet.info.name)} width={iconSize} height={iconSize} alt="" />
				</div>
			{:else}
				<div class="icon placeholder" style:width="{iconSize}px" style:height="{iconSize}px"></div>
			{/if}
		</div>
	{/if}
</div>

<style>
	.group {
		display: flex;
		gap: 4px;

		& .hero {
			border-radius: 7px;
			overflow: hidden;
			background-color: #3d3d3d;
		}

		& .column {
			display: flex;
			flex-direction: column;
			gap: 4px;
		}

		& .icon {
			border-radius: 5px;
			overflow: hidden;

			&.equipment {
				background: linear-gradient(315deg, rgba(16, 124, 198, 1) 0%, rgba(48, 184, 253, 1) 100%);

				&.epic {
					background: linear-gradient(315deg, rgba(146, 40, 202, 1) 0%, rgba(187, 65, 245, 1) 100%);
				}

				&.legendary {
					background: linear-gradient(315deg, rgba(246, 148, 33, 1) 0%, rgba(254, 219, 85, 1) 100%);
				}
			}

			&.pet {
				background-color: #3d3d3d;
			}

			&.placeholder {
				background-color: #2f2f2f;
				border: 1px dashed var(--grey-500);
			}
		}
	}
</style>

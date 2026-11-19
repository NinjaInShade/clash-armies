<script lang="ts">
	import ImgHeroes from '#assets/ui/barb-king.webp';
	import ImgClanCastle from '#assets/ui/clan-castle.webp';
	import ImgSieges from '#assets/ui/sieges.webp';
	import ImgSpells from '#assets/ui/spells.webp';
	import ImgTroops from '#assets/ui/troops.webp';
	import { equipmentImgURL, heroImgURL, petImgURL, unitImgURL } from '#client/assets.ts';
	import ClampedText from '#components/ClampedText.svelte';
	import InfoTip from '#components/InfoTooltip.svelte';
	import type { LiveMetaArmyStats, LiveMetaChoice } from '#models/Army.svelte.ts';
	import { formatNumber, formatPercent } from '#shared/format.ts';

	type Props = {
		stats: LiveMetaArmyStats;
		/** Which option of each choice the army shown uses, by choice key (null when unknown) */
		armyOptions?: Record<string, string[]> | null;
	};
	const { stats, armyOptions = null }: Props = $props();

	function isInArmy(choiceKey: string, optionKey: string) {
		return armyOptions?.[choiceKey]?.includes(optionKey) ?? false;
	}

	/** Whether the army's options are marked - only where it doesn't use the pick (or there's none), as it mostly does */
	function marksArmy(choice: LiveMetaChoice) {
		return choice.pick === null || !isInArmy(choice.key, choice.pick);
	}

	/** The army's options of a choice that aren't shown (e.g. used in too few battles), so it's clear the army doesn't use the pick */
	function unshownArmyOptions(choice: LiveMetaChoice) {
		const shown = new Set(choice.options.map((option) => option.key));
		return (armyOptions?.[choice.key] ?? []).filter((key) => !shown.has(key));
	}

	/** Icons of an option, shown before its name, undefined when there are none (e.g. "None") */
	function optionIcons(choiceKey: string, names: string[]) {
		const [kind] = choiceKey.split(':');
		if (!names.length) {
			return undefined;
		}
		switch (kind) {
			case 'troops':
			case 'spells':
			case 'siege':
			case 'clanCastle':
			case 'clanCastleSpells':
				return names.map((name) => ({ name, src: unitImgURL(name, 'small') }));
			case 'heroes':
				return names.map((name) => ({ name, src: heroImgURL(name) }));
			case 'equipment':
				return names.map((name) => ({ name, src: equipmentImgURL(name, 'small') }));
			case 'pet':
				return names.map((name) => ({ name, src: petImgURL(name) }));
			default:
				return undefined;
		}
	}

	function choiceTitle(key: string) {
		const [kind, hero] = key.split(':');
		switch (kind) {
			case 'troops':
				return 'Support troops';
			case 'heroes':
				return 'Heroes';
			case 'spells':
				return 'Spells';
			case 'equipment':
				return `${hero} equipment`;
			case 'pet':
				return `${hero} pet`;
			case 'siege':
				return 'Siege machine';
			case 'clanCastle':
				return 'Clan castle troops';
			case 'clanCastleSpells':
				return 'Clan castle spells';
			default:
				return key;
		}
	}

	function choiceIcon(key: string) {
		const [kind, hero] = key.split(':');
		switch (kind) {
			case 'troops':
				return ImgTroops;
			case 'heroes':
				return ImgHeroes;
			case 'spells':
				return ImgSpells;
			case 'equipment':
			case 'pet':
				return heroImgURL(hero);
			case 'siege':
				return ImgSieges;
			case 'clanCastle':
			case 'clanCastleSpells':
				return ImgClanCastle;
			default:
				return undefined;
		}
	}
</script>

<div class="live-meta-choices">
	{#if stats.choices.length}
		<div class="choices">
			{#each stats.choices as choice (choice.key)}
				{@const icon = choiceIcon(choice.key)}
				<section class="choice">
					<header>
						{#if icon}
							<img class="icon" src={icon} alt="" />
						{/if}
						<div class="heading">
							<h3 title={choiceTitle(choice.key)}>{choiceTitle(choice.key)}</h3>
							<span class="n">{formatNumber(choice.battles)} battles</span>
						</div>
					</header>
					<table>
						<thead>
							<tr>
								<th class="name">Option</th>
								<th title="Share of battles">Used</th>
								<th title="3-star rate when used">3★</th>
							</tr>
						</thead>
						<tbody>
							{#each choice.options as option (option.key)}
								{@const icons = optionIcons(choice.key, option.names)}
								<tr class:pick={option.key === choice.pick}>
									<td class="name" title={option.key}>
										<span class="bar" style="width: {Math.round((option.battles / choice.battles) * 100)}%"></span>
										<span class="option">
											{#if icons}
												<span class="icons">
													{#each icons as icon, idx (idx)}
														<img src={icon.src} alt="" />
													{/each}
												</span>
											{/if}
											<span class="label">{option.key}</span>
											{#if marksArmy(choice) && isInArmy(choice.key, option.key)}
												<span class="tag army-tag" title="Used by the army above">In army</span>
											{:else if option.key === choice.pick}
												<span class="tag pick-tag" title="Best for this part on its own, across every version of this army">Pick</span>
											{/if}
										</span>
									</td>
									<td>{formatPercent(option.battles, choice.battles)}</td>
									<td title="{formatNumber(option.threeStars)} of {formatNumber(option.battles)} battles">
										{formatPercent(option.threeStars, option.battles)}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
					{#if marksArmy(choice) && unshownArmyOptions(choice).length}
						<div class="army-note">
							{choice.multiple ? 'The army above also has' : 'The army above uses'}
							{unshownArmyOptions(choice).join(', ')}
							<InfoTip label="Why it isn't listed">
								This list only shows the most popular options. The army above is the one players actually use that's closest to the picks, so it can include a
								less common choice.
							</InfoTip>
						</div>
					{/if}
				</section>
			{/each}
		</div>
	{:else}
		<p class="note">Not enough battles yet to show choices (needs {stats.minStatBattles}).</p>
	{/if}
</div>

<style>
	.note {
		color: var(--grey-400);
		font-size: var(--fs-sm);
		margin-bottom: 12px;
	}

	.choices {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
		gap: 8px;
	}

	.choice {
		background-color: var(--grey-850);
		border: 1px dashed var(--grey-550);
		border-radius: 8px;
		padding: 12px 14px 10px 14px;
	}

	.choice header {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 10px;

		& .icon {
			flex-shrink: 0;
			height: 32px;
			width: 32px;
			object-fit: contain;
		}

		& .heading {
			display: flex;
			flex-flow: column nowrap;
			/* Lets the title shrink, so it can be cut off rather than wrap */
			min-width: 0;
		}

		& h3 {
			font-family: 'Poppins', sans-serif;
			font-size: var(--fs);
			line-height: var(--fs-lh);
			color: var(--grey-100);
			white-space: nowrap;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		& .n {
			color: var(--grey-400);
			font-size: 12px;
			line-height: 16px;
		}
	}

	table {
		width: 100%;
		/* Fixed, so long option names are cut off rather than widening the table */
		table-layout: fixed;
		/* Separate, so the first row's spacing border doesn't merge with (and hide) the header line */
		border-collapse: separate;
		border-spacing: 0;
		font-size: var(--fs-sm);

		& th {
			text-align: right;
			color: var(--grey-400);
			font-size: 11px;
			font-weight: 600;
			text-transform: uppercase;
			letter-spacing: 0.5px;
			padding: 0 6px 6px 6px;
			border-bottom: 1px solid var(--grey-600);
		}

		/* Gap between the header line and the first row's bar */
		& tbody tr:first-child td {
			border-top: 4px solid transparent;
		}

		& th.name {
			text-align: left;
			padding-left: 4px;
		}

		& td {
			text-align: right;
			color: var(--grey-100);
			padding: 5px 6px;
			white-space: nowrap;
			/* Digits line up down each column */
			font-variant-numeric: tabular-nums;
		}

		/* Fixed widths, so the columns line up across every choice */
		& th:not(.name),
		& td:not(.name) {
			width: 52px;
			min-width: 52px;
		}

		& td.name {
			position: relative;
			text-align: left;
		}

		& tr.pick td {
			color: var(--primary-400);
		}
	}

	.bar {
		position: absolute;
		left: 0;
		top: 2px;
		bottom: 2px;
		border-radius: 4px;
		background-color: var(--grey-600);
	}

	/* Icons, name and pill on one line, where only the name shrinks (cut off with an ellipsis) */
	.option {
		position: relative;
		display: flex;
		align-items: center;
		gap: 6px;
	}

	.label {
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.icons {
		display: flex;
		flex-shrink: 0;
		gap: 3px;
		padding: 2px 0;

		& img {
			width: 26px;
			height: 26px;
			border-radius: 4px;
		}
	}

	.tag {
		flex-shrink: 0;
		/* Always at the right end, however long the name */
		margin-left: auto;
		text-transform: uppercase;
		font-size: 10px;
		line-height: 10px;
		font-weight: 700;
		border-radius: 4px;
		padding: 5px 5px;
		white-space: nowrap;
	}

	.pick-tag {
		background-color: #4c4538;
		color: #e0a553;
	}

	.army-tag {
		background-color: var(--grey-600);
		color: var(--grey-100);
	}

	.army-note {
		color: var(--grey-400);
		font-size: 12px;
		line-height: 16px;
		margin-top: 6px;
	}
</style>

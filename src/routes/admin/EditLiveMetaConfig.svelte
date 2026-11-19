<script lang="ts">
	import { getContext } from 'svelte';
	import Button from '#components/Button.svelte';
	import Errors from '#components/Errors.svelte';
	import Fieldset from '#components/Fieldset.svelte';
	import Input from '#components/Input.svelte';
	import type { EditableLiveMetaConfig } from '#server/api/LiveMetaAdminAPI.ts';
	import type { LiveMetaConfig } from '#server/clash/archetypeScoring.ts';
	import { HTTPError, type APIErrors } from '#shared/http.ts';
	import type { AppState } from '#types';

	type NumberKey = Exclude<keyof EditableLiveMetaConfig, 'proTierFloors'>;
	type Field = { key: NumberKey; label: string; hint: string; percent?: boolean };

	type Draft = { values: Record<NumberKey, number | null>; floors: Record<number, number | null> };

	type Props = {
		/** Current values */
		config: LiveMetaConfig;
		/** Values without any changes */
		defaults: LiveMetaConfig;
		/** Called once saved */
		onSaved: () => Promise<void> | void;
	};
	const { config, defaults, onSaved }: Props = $props();

	const fields: Field[] = [
		{ key: 'windowDays', label: 'Window (days)', hint: 'Battles considered' },
		{ key: 'minNearFullTroopBattles', label: 'Minimum near-full battles', hint: 'Battles deploying 90% of troops, for an army to be ranked' },
		{ key: 'minPlayers', label: 'Minimum players', hint: 'For an army to be ranked' },
		{ key: 'maxListSize', label: 'Max list size', hint: 'Most armies listed per town hall (they stay listed while ranked within 20% more)' },
		{ key: 'retireDays', label: 'Retire after (days)', hint: 'Without ranking within 20% over the max list size' },
		{ key: 'minStatBattles', label: 'Minimum choice battles', hint: 'Choices on fewer are hidden, and an option needs this many to be recommended' },
		{ key: 'minStatPlayers', label: 'Minimum choice players', hint: 'An option needs this many players to be recommended' },
		{ key: 'minChoiceShare', label: 'Minimum choice share (%)', hint: "An option needs this share of a choice's battles to be recommended", percent: true },
	];

	const app = getContext<AppState>('app');

	// Newest first, including any with a floor the game data doesn't have (so saving keeps it)
	const townHalls = $derived.by(() => {
		return Array.from(new Set([...app.gameData.townHalls.map((townHall) => townHall.level), ...Object.keys(config.proTierFloors).map(Number)])).toSorted(
			(a, b) => b - a
		);
	});

	let draft = $state<Draft>(toDraft(config));
	let errors = $state<APIErrors | null>(null);
	let editing = $state(false);
	let saving = $state(false);

	const defaultDraft = $derived(toDraft(defaults));
	const saveDisabled = $derived(saving || Object.values(draft.values).some((value) => typeof value !== 'number'));

	// Shows the latest values (e.g. after a refresh) while not editing
	$effect(() => {
		if (!editing) {
			draft = toDraft(config);
		}
	});

	function toDraft(source: LiveMetaConfig): Draft {
		const valuesEntries = fields.map(({ key, percent }) => [key, percent ? Math.round(source[key] * 1000) / 10 : source[key]]);
		const values = Object.fromEntries(valuesEntries) as Record<NumberKey, number | null>;
		// Every town hall gets a field, empty meaning no floor
		const floors = Object.fromEntries(townHalls.map((townHall) => [townHall, source.proTierFloors[townHall] ?? null]));
		return { values, floors };
	}

	function fromDraft(draft: Draft): EditableLiveMetaConfig {
		const values = Object.fromEntries(fields.map(({ key, percent }) => [key, percent ? (draft.values[key] ?? 0) / 100 : (draft.values[key] ?? 0)]));
		const floors = Object.fromEntries(Object.entries(draft.floors).filter(([, floor]) => floor !== null));
		return { ...values, proTierFloors: floors } as EditableLiveMetaConfig;
	}

	function startEdit() {
		draft = toDraft(config);
		errors = null;
		editing = true;
	}

	function cancelEdit() {
		draft = toDraft(config);
		errors = null;
		editing = false;
	}

	function resetToDefaults() {
		draft = toDraft(defaults);
	}

	/** Labels of what the draft changes from the current config */
	function describeChanges() {
		const current = toDraft(config);
		const changed = fields.filter(({ key }) => draft.values[key] !== current.values[key]).map(({ label }) => label.replace(/ \(.*\)$/, ''));
		for (const townHall of townHalls) {
			if (draft.floors[townHall] !== current.floors[townHall]) {
				changed.push(`TH${townHall} floor`);
			}
		}
		return changed;
	}

	async function save() {
		const changes = describeChanges();
		if (!changes.length) {
			editing = false;
			return;
		}

		const confirmed = await app.confirm(`Change ${changes.join(', ')}? Listings change on the next run (or "Run listing now").`);
		if (!confirmed) {
			return;
		}

		saving = true;
		try {
			await app.http.post('/api/meta/config', fromDraft(draft));
			errors = null;
		} catch (err: unknown) {
			if (err instanceof HTTPError) {
				errors = err.errors ?? err.message;
			}
			return;
		} finally {
			saving = false;
		}

		editing = false;
		await onSaved();
	}
</script>

<div class="edit-live-meta-config">
	<div class="fields">
		{#each fields as field (field.key)}
			<Fieldset label={field.label} htmlName={field.key}>
				<Input type="number" bind:value={draft.values[field.key]} disabled={!editing} />
				<small class="hint" class:changed={draft.values[field.key] !== defaultDraft.values[field.key]}>
					{field.hint} (default {defaultDraft.values[field.key]})
				</small>
			</Fieldset>
		{/each}
	</div>

	<div class="floors">
		<h3>Pro tier floor per town hall</h3>
		<p class="hint">
			Minimum league tier of the attacker (e.g. 36 is Legend I, 33 Electro). Empty means no floor, which also counts battles without a known tier.
		</p>
		<div class="floor-fields">
			{#each townHalls as townHall (townHall)}
				<Fieldset label="TH{townHall}" htmlName="floor-{townHall}">
					<Input type="number" bind:value={draft.floors[townHall]} disabled={!editing} placeholder="None" />
					<small class="hint" class:changed={draft.floors[townHall] !== defaultDraft.floors[townHall]}>
						Default {defaultDraft.floors[townHall] ?? 'none'}
					</small>
				</Fieldset>
			{/each}
		</div>
	</div>

	<div class="errors-container">
		<Errors {errors} />
	</div>

	<div class="controls">
		{#if editing}
			<Button onClick={cancelEdit} disabled={saving}>Cancel</Button>
			<Button onClick={resetToDefaults} disabled={saving}>Reset to defaults</Button>
			<Button onClick={save} disabled={saveDisabled} theme="danger">Save</Button>
		{:else}
			<Button onClick={startEdit}>Edit</Button>
		{/if}
	</div>
</div>

<style>
	.errors-container:not(:empty) {
		padding: 0 1.5em 1.5em 1.5em;
	}

	.controls {
		display: flex;
		justify-content: flex-end;
		border-top: 1px solid var(--grey-700);
		padding: 1em 1.5em;
		gap: 0.5em;
	}

	.hint {
		color: var(--grey-400);

		&.changed {
			color: var(--primary-400);
		}
	}

	.floors {
		padding: 0 1.5em 1.5em 1.5em;

		& h3 {
			color: var(--grey-100);
			margin-bottom: 0.25em;
		}

		& > .hint {
			display: block;
			margin-bottom: 0.75em;
		}
	}

	.edit-live-meta-config {
		background-color: var(--grey-900);
		border-radius: 8px;

		/* Hide the number input step controls */
		* :global(input[type='number']) {
			appearance: textfield;
		}

		& .fields {
			display: grid;
			grid-template-columns: repeat(2, 1fr);
			gap: 1em;
			padding: 1.5em;
			--input-width: 100%;

			@media (max-width: 450px) {
				grid-template-columns: 1fr;
			}
		}

		& .floor-fields {
			display: grid;
			grid-template-columns: repeat(auto-fill, minmax(90px, 1fr));
			gap: 1em;
			--input-width: 100%;
		}
	}
</style>

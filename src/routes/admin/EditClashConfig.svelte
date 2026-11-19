<script lang="ts">
	import { getContext } from 'svelte';
	import Button from '#components/Button.svelte';
	import Errors from '#components/Errors.svelte';
	import Fieldset from '#components/Fieldset.svelte';
	import Input from '#components/Input.svelte';
	import type { EditableCollectorConfig } from '#server/api/ClashAdminAPI.ts';
	import { HTTPError, type APIErrors } from '#shared/http.ts';
	import { MIN_RANKED_TOWN_HALL, townHallQuota } from '#shared/utils.ts';
	import type { AppState } from '#types';

	type NumberKey = Exclude<keyof EditableCollectorConfig, 'townHallQuotas'>;
	type Field = { key: NumberKey; label: string; hint: string };

	/** Quotas by town hall, null for no quota of its own */
	type Draft = { values: Record<NumberKey, number | null>; quotas: Record<number, number | null> };

	type Props = {
		/** Current values */
		config: EditableCollectorConfig;
		/** Values without any changes */
		defaults: EditableCollectorConfig;
		/** Called once saved */
		onSaved: () => Promise<void> | void;
	};
	const { config, defaults, onSaved }: Props = $props();

	const fields: Field[] = [{ key: 'maxProfileChecks', label: 'Profile checks per discovery', hint: 'One request each' }];

	const app = getContext<AppState>('app');

	// Every town hall that can have a quota, newest first
	const quotaTownHalls = $derived.by(() => {
		const levels = new Set([
			...app.gameData.townHalls.map((townHall) => townHall.level).filter((level) => level >= MIN_RANKED_TOWN_HALL),
			...Object.keys(config.townHallQuotas).map(Number),
			...Object.keys(defaults.townHallQuotas).map(Number),
		]);
		return Array.from(levels).toSorted((a, b) => b - a);
	});

	let draft = $state<Draft>(toDraft(config));
	let errors = $state<APIErrors | null>(null);
	let editing = $state(false);
	let saving = $state(false);

	const defaultDraft = $derived(toDraft(defaults));
	const saveDisabled = $derived.by(() => {
		if (saving) {
			return true;
		}
		return Object.values(draft.values).some((value) => typeof value !== 'number');
	});

	// Shows the latest values (e.g. after a refresh) while not editing
	$effect(() => {
		if (!editing) {
			draft = toDraft(config);
		}
	});

	function toDraft(source: EditableCollectorConfig): Draft {
		const valuesEntries = fields.map(({ key }) => [key, source[key]]);
		const values = Object.fromEntries(valuesEntries) as Record<NumberKey, number | null>;
		const quotas = Object.fromEntries(quotaTownHalls.map((townHall) => [townHall, source.townHallQuotas[townHall] ?? null]));
		return { values, quotas };
	}

	function fromDraft(draft: Draft): EditableCollectorConfig {
		const valuesEntries = fields.map(({ key }) => [key, draft.values[key] ?? 0]);
		const values = Object.fromEntries(valuesEntries);
		return { ...values, townHallQuotas: ownQuotas(draft) } as EditableCollectorConfig;
	}

	/** The draft's quotas, without town halls that have none of their own */
	function ownQuotas(draft: Draft) {
		return Object.fromEntries(Object.entries(draft.quotas).filter(([_, quota]) => typeof quota === 'number')) as Record<number, number>;
	}

	/** What a town hall without a quota of its own takes */
	function inheritedQuota(townHall: number) {
		const quota = townHallQuota(ownQuotas(draft), townHall);
		return quota ? `Takes ${quota}` : 'None';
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
		for (const townHall of quotaTownHalls) {
			if (draft.quotas[townHall] !== current.quotas[townHall]) {
				changed.push(`TH${townHall} quota`);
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

		const confirmed = await app.confirm(`Change ${changes.join(', ')}? Changes apply immediately.`);
		if (!confirmed) {
			return;
		}

		saving = true;
		try {
			await app.http.post('/api/clash/config', fromDraft(draft));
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

<div class="edit-clash-config">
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

	<div class="quotas">
		<h3>Players tracked per town hall</h3>
		<p class="hint">Empty for no quota - a town hall newer than every one with a quota takes the newest quota (e.g. just released), others aren't tracked</p>
		<div class="quota-fields">
			{#each quotaTownHalls as townHall (townHall)}
				<Fieldset label="TH{townHall}" htmlName="quota-{townHall}">
					<Input type="number" bind:value={draft.quotas[townHall]} disabled={!editing} placeholder={inheritedQuota(townHall)} />
					<small class="hint" class:changed={draft.quotas[townHall] !== defaultDraft.quotas[townHall]}>Default {defaultDraft.quotas[townHall] ?? 'none'}</small>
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

	.quotas {
		padding: 0 1.5em 1.5em 1.5em;

		& h3 {
			color: var(--grey-100);
		}

		& p {
			margin: 0.25em 0 0.75em 0;
		}
	}

	.edit-clash-config {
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

		& .quota-fields {
			display: grid;
			grid-template-columns: repeat(auto-fill, minmax(90px, 1fr));
			gap: 1em;
			--input-width: 100%;
		}
	}
</style>

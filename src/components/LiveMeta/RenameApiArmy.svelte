<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { getContext } from 'svelte';
	import Button from '#components/Button.svelte';
	import Errors from '#components/Errors.svelte';
	import Fieldset from '#components/Fieldset.svelte';
	import Input from '#components/Input.svelte';
	import Modal from '#components/Modal.svelte';
	import { HTTPError, type APIErrors } from '#shared/http.ts';
	import type { AppState } from '#types';

	type Props = {
		armyId: number;
		/** Its current name */
		name: string;
		/** Function that closes the modal */
		close: () => void;
	};
	const { close, armyId, name }: Props = $props();

	const app = getContext<AppState>('app');

	let customName = $state<string | null>(name);
	let errors = $state<APIErrors | null>(null);

	async function save(value: string | null) {
		if (value !== null && value.trim() === name) {
			close();
			return;
		}
		try {
			await app.http.post('/api/meta/name', { armyId, customName: value?.trim() || null });
		} catch (err: unknown) {
			if (err instanceof HTTPError) {
				errors = err.errors ?? err.message;
			}
			return;
		}
		await refreshAll();
		close();
	}
</script>

{#snippet controls()}
	<div class="controls">
		<Button onClick={close}>Cancel</Button>
		<div>
			<Button onClick={() => save(null)}>Use generated name</Button>
			<Button onClick={() => save(customName)}>Save</Button>
		</div>
	</div>
{/snippet}

<Modal title="Rename Live Meta army" {close} {controls}>
	<div class="errors-container">
		<Errors {errors} />
	</div>

	<Fieldset label="Name" htmlName="customName" --input-width="100%">
		<Input bind:value={customName} name="customName" />
		<p class="hint">Kept when its troops are refreshed. Use generated name if you want naming to back to its core troops.</p>
	</Fieldset>
</Modal>

<style>
	.errors-container:not(:empty) {
		margin-bottom: 1em;
	}

	.hint {
		font-size: var(--fs-sm);
		line-height: var(--fs-sm-lh);
		color: var(--grey-400);
		white-space: normal;
	}

	.controls {
		display: flex;
		justify-content: space-between;
		width: 100%;
		gap: 0.5em;

		& > div {
			display: flex;
			gap: 0.5em;
		}
	}
</style>

<script lang="ts">
	import { refreshAll } from '$app/navigation';
	import { getContext } from 'svelte';
	import AnnouncementBanner from '#components/AnnouncementBanner.svelte';
	import Button from '#components/Button.svelte';
	import Errors from '#components/Errors.svelte';
	import Fieldset from '#components/Fieldset.svelte';
	import Select from '#components/Select.svelte';
	import TextArea from '#components/TextArea.svelte';
	import { ANNOUNCEMENT_MAX_LENGTH, type Announcement, type AnnouncementTheme } from '#shared/announcement.ts';
	import { HTTPError, type APIErrors } from '#shared/http.ts';
	import type { AppState } from '#types';

	type Props = {
		/** The one showing (null if none) */
		announcement: Announcement | null;
	};
	const { announcement }: Props = $props();

	type Draft = { message: string; theme: AnnouncementTheme };

	const app = getContext<AppState>('app');

	const themes = [{ value: 'info', label: 'Info' }];

	let draft = $state<Draft>(toDraft(announcement));

	let errors = $state<APIErrors | null>(null);
	let editing = $state(false);
	let saving = $state(false);

	const trimmedMessage = $derived(draft.message.trim());
	const tooLong = $derived(trimmedMessage.length > ANNOUNCEMENT_MAX_LENGTH);
	const saveDisabled = $derived(saving || !trimmedMessage || tooLong);

	/** What visitors will see (or are seeing, when not editing) */
	const preview = $derived.by((): Announcement | null => {
		if (!editing) {
			return announcement;
		}
		if (!trimmedMessage) {
			return null;
		}
		return { message: trimmedMessage, theme: draft.theme, updatedAt: 0, updatedBy: null };
	});

	function toDraft(announcement: Announcement | null): Draft {
		return { message: announcement?.message ?? '', theme: announcement?.theme ?? 'info' };
	}

	function startEdit() {
		draft = toDraft(announcement);
		errors = null;
		editing = true;
	}

	function cancelEdit() {
		draft = toDraft(announcement);
		errors = null;
		editing = false;
	}

	async function save() {
		const confirmed = await app.confirm('Show this announcement to every visitor? It will reappear for anyone who dismissed the last one.');
		if (!confirmed) {
			return;
		}
		await post(draft);
	}

	async function remove() {
		const confirmed = await app.confirm('Are you sure you want to remove the announcement?');
		if (!confirmed) {
			return;
		}
		await post({ message: '', theme: draft.theme });
	}

	async function post(data: Draft) {
		saving = true;
		try {
			await app.http.post('/api/announcement', data);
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
		await refreshAll();
	}
</script>

<div class="edit-announcement">
	<div class="preview">
		{#if preview}
			<AnnouncementBanner announcement={preview} dismissible={false} />
		{:else}
			<p class="body empty">No announcement is showing</p>
		{/if}
	</div>

	{#if editing}
		<div class="fields">
			<Fieldset label="Message" htmlName="announcementMessage">
				<TextArea
					bind:value={draft.message}
					placeholder="Enter announcement"
					error={tooLong ? `${trimmedMessage.length}/${ANNOUNCEMENT_MAX_LENGTH} characters` : null}
					rows={3}
				/>
			</Fieldset>
			<Fieldset label="Theme" htmlName="announcementTheme">
				<Select bind:value={draft.theme} data={themes} />
			</Fieldset>
		</div>
		<p class="body hint">Links will be clickable and line breaks are kept.</p>
	{/if}

	<div class="errors-container">
		<Errors {errors} />
	</div>

	<div class="controls">
		{#if editing}
			<Button onClick={cancelEdit} disabled={saving}>Cancel</Button>
			<Button onClick={save} disabled={saveDisabled} theme="danger">Save</Button>
		{:else}
			{#if announcement}
				<Button onClick={remove} disabled={saving} theme="danger">Remove</Button>
			{/if}
			<Button onClick={startEdit}>{announcement ? 'Edit' : 'Add'}</Button>
		{/if}
	</div>
</div>

<style>
	.edit-announcement {
		background-color: var(--grey-900);
		border-radius: 8px;
		overflow: hidden;
	}

	.preview {
		--side-padding: 1.5em;
		border-bottom: 1px solid var(--grey-700);

		& :global(.announcement) {
			border-bottom: none;
		}
	}

	.empty {
		padding: 1em 1.5em;
		color: var(--grey-400);
	}

	.fields {
		display: grid;
		grid-template-columns: 1fr 200px;
		align-items: start;
		gap: 1em;
		padding: 1.5em 1.5em 0 1.5em;
		--input-width: 100%;
	}

	.hint {
		padding: 0.5em 1.5em 1.5em 1.5em;
		color: var(--grey-400);
		font-size: var(--fs-sm);
	}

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

	@media (max-width: 650px) {
		.fields {
			grid-template-columns: 1fr;
		}
	}
</style>

<script lang="ts">
	import { getContext } from 'svelte';
	import { openInGame, getOpenBtnTitle } from '#client/army.ts';
	import type { ArmyModel } from '#models/Army.svelte.ts';
	import type { AppState } from '#types';
	import OpenInGameIcon from './OpenInGameIcon.svelte';

	type Props = {
		model: ArmyModel;
		size?: 'regular' | 'large';
	};
	const { model, size = 'regular' }: Props = $props();
	const app = getContext<AppState>('app');
</script>

<button class="utility-btn {size}" onclick={() => openInGame(model, app)} title={getOpenBtnTitle(model)}>
	<OpenInGameIcon />
	Open
</button>

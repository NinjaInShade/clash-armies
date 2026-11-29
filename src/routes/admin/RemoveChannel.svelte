<script lang="ts">
	import Button from '#components/Button.svelte';

	type Props = {
		onRemove?: () => Promise<void> | void;
	};
	const { onRemove }: Props = $props();
</script>

<Button theme="danger" onClick={onRemove}>Remove</Button>

<script lang="ts">
	import { page } from '$app/state';
	import { paginatedCanonical } from '#shared/utils.ts';

	type Props = {
		/** The page's title (NOTE: a "ClashArmies • " prefix is added automatically) */
		title?: string;
		/** The meta description */
		description?: string;
		/** Path of the page's canonical URL, e.g. "/armies"*/
		canonical?: string;
		/** Whether `canonical` is a paginated list, see {@link paginatedCanonical} */
		paginated?: boolean;
		/**
		 * Title for link previews (Open Graph).
		 * 
		 * @default title, without the prefix
		 */
		ogTitle?: string;
		/**
		 * Description for link previews (Open Graph).
		 *
		 * @default description
		 */
		ogDescription?: string;
	const { title, description, canonical, paginated = false, ogTitle, ogDescription }: Props = $props();

	const SITE_ORIGIN = 'https://clasharmies.com';

	const canonicalURL = $derived.by(() => {
		if (canonical === undefined) {
			return null;
		}
		let path = canonical;
		if (paginated) {
			path = paginatedCanonical(canonical, page.url.searchParams);
		}
		return absoluteURL(path);
	});
	const previewURL = $derived(canonicalURL ?? absoluteURL(page.url.pathname));
	const previewTitle = $derived(ogTitle ?? title);
	const previewDescription = $derived(ogDescription ?? description);
	function absoluteURL(path: string) {
		return path === '/' ? SITE_ORIGIN : `${SITE_ORIGIN}${path}`;
	}
</script>

<svelte:head>
	{#if title}
		<title>ClashArmies • {title}</title>
	{/if}
	{#if description}
		<meta name="description" content={description} />
	{/if}
	{#if canonicalURL}
		<link rel="canonical" href={canonicalURL} />
	{/if}
	<meta property="og:url" content={previewURL} />
	{#if previewTitle}
		<meta property="og:title" content={previewTitle} />
	{/if}
	{#if previewDescription}
		<meta property="og:description" content={previewDescription} />
	{/if}
</svelte:head>

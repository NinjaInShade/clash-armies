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
		/**
		 * Path of the page's link preview image.
		 *
		 * @default the site's default image (see `OgImageAPI.defaultImagePath`)
		 */
		ogImage?: string | null;
	};
	const { title, description, canonical, paginated = false, ogTitle, ogDescription, ogImage }: Props = $props();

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
	// From the request's origin (unlike the canonical URL), so previews also work in dev and staging
	const previewImage = $derived(new URL(ogImage ?? page.data.defaultOgImage ?? '/og/default.jpg', page.url.origin).href);

	function absoluteURL(path: string) {
		return path === '/' ? SITE_ORIGIN : `${SITE_ORIGIN}${path}`;
	}

	/**
	 * DEV: handy shortcut for easily and quickly testing a page's OG image (Alt+Shift+O). Opens the preview in a new tab.
	 */
	function onKeyDown(ev: KeyboardEvent) {
		if (!ev.altKey || !ev.shiftKey || ev.key !== 'O') {
			return;
		}
		ev.preventDefault();

		const url = new URL(previewImage);
		url.searchParams.set('t', `${Date.now()}`); // Cache bust
		window.open(url, '_blank', 'noopener');
	}
</script>

<svelte:window onkeydown={onKeyDown} />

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
	<meta property="og:image" content={previewImage} />
	<meta property="og:image:type" content="image/jpeg" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
</svelte:head>

import { Renderer } from '@takumi-rs/core';
import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { MiB } from '#shared/utils.ts';
import { loadFonts, loadImageData } from './assets.ts';
import BASE_CSS from './base.css?raw';

export type OgTemplate = { html: string; css: string[] };

// Size of every OG image, as recommended by https://www.opengraph.to/articles/non-optimal-image-size
export const OG_WIDTH = 1200;
export const OG_HEIGHT = 630;

/** Memory the renderer keeps across renders (mostly decoded images) */
const RENDERER_CACHE_BYTES = MiB * 64;

let renderer: Promise<Renderer> | null = null;

/**
 * Renders a component to the HTML and CSS of an image that can then be rendered by {@link renderJPEG}.
 *
 * Components are written in plain svelte, like the rest of the site, but with some caveats:
 * - `<svelte:options css="injected" />` is needed, so styles are *definitely* rendered in the markup and not separately via CSR
 * - Images need to go via `imageSrc`
 */
export function template<Props extends Record<string, unknown>>(component: Component<Props>, props: Props): OgTemplate {
	const { head, body } = render(component, { props });

	const css: string[] = [];
	const styled = new Set<string>();
	for (const [, hash, styles] of head.matchAll(/<style id="(svelte-[a-z0-9]+)">([\s\S]*?)<\/style>/g)) {
		styled.add(hash);
		css.push(styles);
	}

	// Without this, a component's styles are silently left out
	for (const [hash] of body.matchAll(/\bsvelte-[a-z0-9]+\b/g)) {
		if (!styled.has(hash)) {
			throw new Error(`Expected the styles of ".${hash}" to be rendered, add <svelte:options css="injected" /> to its component`);
		}
	}

	return { html: body, css };
}

/**
 * Renders an image to a JPEG.
 *
 * @throws if it uses an image that doesn't exist
 */
export async function renderJPEG({ html, css }: OgTemplate, signal?: AbortSignal): Promise<Buffer<ArrayBuffer>> {
	const instance = await getRenderer();
	const prepared = await instance.prepare(html, {
		width: OG_WIDTH,
		height: OG_HEIGHT,
		stylesheets: [BASE_CSS, ...css],
		images: {
			// Use our own fetcher, so images are only ever our site's own
			fetch: fetchImage,
		},
		signal,
	});
	return instance.render(prepared, { format: 'jpeg', quality: 85, signal });
}

function getRenderer() {
	// Only one for the process, so decoded images and fonts are kept across renders
	renderer ??= (async () => {
		// Renders with Takumi, which lays it out and draws it natively on its own threads
		const instance = new Renderer({ cache: { maxBytes: RENDERER_CACHE_BYTES } });
		for (const font of await loadFonts()) {
			await instance.registerFont(font);
		}
		return instance;
	})().catch((err) => {
		renderer = null;
		throw err;
	});
	return renderer;
}

async function fetchImage(src: string): Promise<Response> {
	return new Response(await loadImageData(src));
}

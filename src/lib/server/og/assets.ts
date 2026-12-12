import { read } from '$app/server';
import FontClashBold from '#assets/fonts/Clash_Bold.woff2';
import FontPoppins500 from '#assets/fonts/poppins-v19-latin-500.woff2';
import FontPoppins700 from '#assets/fonts/poppins-v19-latin-700.woff2';
import ImgStar from '#assets/ui/bb-star.webp';
import ImgLava from '#assets/ui/bg-lava.webp';
import ImgClanCastle from '#assets/ui/clan-castle.webp';
import ImgClock from '#assets/ui/clock.webp';
import ImgLegends from '#assets/ui/league-legend.webp';
import ImgSwords from '#assets/ui/swords.webp';

export type OgFont = { name: string; data: ArrayBuffer; weight: 500 | 700; style: 'normal' };

/**
 * Images and fonts for OG images.
 *
 * Templates refer to images by {@link imageSrc}, which the renderer loads with {@link loadImageData} (see `render.ts`).
 */

const glob = {
	townHalls: import.meta.glob<string>(['#assets/town-halls/*.webp', '!**/*_small.webp', '!**/*_large.webp'], { eager: true, query: '?url', import: 'default' }),
	units: import.meta.glob<string>('#assets/units/*_small.webp', { eager: true, query: '?url', import: 'default' }),
	heroes: import.meta.glob<string>(['#assets/heroes/*.webp', '!**/*_full-height.webp'], { eager: true, query: '?url', import: 'default' }),
	equipment: import.meta.glob<string>('#assets/heroes/equipment/*_small.webp', { eager: true, query: '?url', import: 'default' }),
	pets: import.meta.glob<string>('#assets/heroes/pets/*.webp', { eager: true, query: '?url', import: 'default' }),
};
const urls = {
	townHalls: byName(glob.townHalls),
	units: byName(glob.units, '_small'),
	heroes: byName(glob.heroes),
	equipment: byName(glob.equipment, '_small'),
	pets: byName(glob.pets),
	ui: new Map([
		['swords', ImgSwords],
		['star', ImgStar],
		['clock', ImgClock],
		['legends', ImgLegends],
		['lava', ImgLava],
		['clanCastle', ImgClanCastle],
	]),
};
export type ImageKind = keyof typeof urls;

/** Files of images by `src` (as raw WebP) */
const images = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

let fonts: Promise<OgFont[]> | null = null;

export function loadFonts(): Promise<OgFont[]> {
	fonts ??= Promise.all([font('Clash', FontClashBold, 700), font('Poppins', FontPoppins500, 500), font('Poppins', FontPoppins700, 700)]).catch((err) => {
		fonts = null;
		throw err;
	});
	return fonts;
}

async function font(name: string, url: string, weight: OgFont['weight']): Promise<OgFont> {
	const data = await read(url).arrayBuffer();
	return { name, data, weight, style: 'normal' };
}

/** Whether an image exists */
export function hasImage(kind: ImageKind, name: string) {
	return urls[kind].has(name);
}

/**
 * The `src` of an image in a template
 *
 * @example <img src={imageSrc('units', 'Barbarian')} />
 *
 * @throws if it doesn't exist (use {@link hasImage} if you need to guard against this)
 */
export function imageSrc(kind: ImageKind, name: string) {
	requireURL(kind, name);
	return `${kind}/${name}`;
}

/**
 * The file of an image by its {@link imageSrc}.
 *
 * @throws if there's no such image, e.g. a remote URL (images should only ever be the site's own)
 */
export function loadImageData(src: string): Promise<Uint8Array<ArrayBuffer>> {
	let image = images.get(src);
	if (!image) {
		const slash = src.indexOf('/');
		const kind = src.slice(0, slash);
		if (slash === -1 || !(kind in urls)) {
			const err = new Error(`Expected an image src like "kind/name", got "${src}"`);
			return Promise.reject(err);
		}
		const url = requireURL(kind as ImageKind, src.slice(slash + 1));
		image = read(url)
			.arrayBuffer()
			.then((data) => new Uint8Array(data));
		image.catch(() => images.delete(src));
		images.set(src, image);
	}
	return image;
}

function requireURL(kind: ImageKind, name: string) {
	const url = urls[kind].get(name);
	if (!url) {
		throw new Error(`Expected ${kind} image "${name}" to exist`);
	}
	return url;
}

function byName(files: Record<string, string>, suffix = '') {
	const map = new Map<string, string>();
	for (const [path, url] of Object.entries(files)) {
		const name = path.split('/').pop()!.replace('.webp', '');
		map.set(suffix ? name.slice(0, -suffix.length) : name, url);
	}
	return map;
}

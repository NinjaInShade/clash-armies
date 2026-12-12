import type { ComponentProps } from 'svelte';
import ArmyImage from './components/ArmyImage.svelte';
import SiteImage from './components/SiteImage.svelte';
import TownHallImage from './components/TownHallImage.svelte';
import { template, type OgTemplate } from './render.ts';

export function armyTemplate(data: ComponentProps<typeof ArmyImage>): OgTemplate {
	return template(ArmyImage, data);
}

export function townHallTemplate(data: ComponentProps<typeof TownHallImage>): OgTemplate {
	return template(TownHallImage, data);
}

export function siteTemplate(data: ComponentProps<typeof SiteImage>): OgTemplate {
	return template(SiteImage, data);
}

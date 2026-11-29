import type { Unit, StaticGameData, Pet, Equipment } from '#shared/gameData.ts';
import { signature, type ResolvedShareCode } from '#shared/shareCode.ts';
import { BANNERS } from '#shared/utils.ts';
import type { UnitHome, Banner } from '#types';
import { CommentModel } from './Comment.svelte';
import { EquipmentModel } from './Equipment.svelte';
import { GuideModel } from './Guide.svelte';
import { PetModel } from './Pet.svelte';
import { UnitModel } from './Unit.svelte';

export type Army = {
	id: number;
	/**
	 * Whether this is a community army (`user`) or a generated live meta army (`api`).
	 */
	source: 'user' | 'api';
	score: number;
	pageViews: number;
	openLinkClicks: number;
	copyLinkClicks: number;
	name: string;
	townHall: number;
	/** The army's identity, null until computed */
	signature: string | null;
	/**
	 * Whether this army has a guide.
	 * Always present, regardless of whether full guide content was fetched.
	 */
	hasGuide: boolean;
	/**
	 * Full guide content - typically only populated when explicitly requested (e.g. `includeGuideContent` in `getArmy`).
	 * Consider using the always-present `hasGuide` if you need to only check if an army has a guide.
	 */
	guide: ArmyGuide | null;
	units: ArmyUnit[];
	pets: ArmyPet[];
	equipment: ArmyEquipment[];
	banner: Banner;
	/**
	 * User-selected army tags.
	 * These get merged with the auto-generated tags in `getTags`
	 */
	tags: string[];
	/**
	 * Number of comments on this army.
	 * Always present, regardless of whether the full comment thread was fetched.
	 */
	commentsCount: number;
	/**
	 * Full comment thread - typically only populated when explicitly requested (e.g. `includeFullComments` in `getArmy`).
	 * Consider using the always-present `commentsCount` if you only need the count.
	 */
	comments: ArmyComment[];
	username: string;
	createdBy: number;
	createdTime: Date;
	updatedTime: Date;
	votes: number;
	userVote: number;
	userBookmarked: boolean;
	/** Live meta stats for its card, for API armies on live meta listings (see `LiveMetaAPI.getListing`) */
	listingStats?: LiveMetaListingStats;
	/** Amount of YouTube videos with an army like this one */
	videoGuides: number;
};
/**
 * The live meta stats an API army's card shows, for armies on live meta listings.
 *
 * A summary of its {@link LiveMetaArmyStats} (which its page shows), but from its archetype's score of the last listing run.
 */
export type LiveMetaListingStats = Pick<LiveMetaArmyStats, 'battles' | 'players' | 'avgDestruction' | 'legendLeague'> & {
	/** 1 is the best of its town hall */
	rank: number;
	/** 0 to 1 */
	threeStarRate: number;
	/** Its town hall's 3-star rate, over every counted battle of that town hall (0 to 1), which says how good `threeStarRate` is */
	townHallThreeStarRate: number;
	/** Whether it has the most battles of its town hall's ranked armies (i.e. its usage, which the rank doesn't consider) */
	mostUsed: boolean;
	/**
	 * Its 3-star rate against its own town hall only (0 to 1), unlike `threeStarRate` which includes battles against higher town halls, which are harder to 3-star.
	 *
	 * Null when every battle was against its own town hall (so it's `threeStarRate`), or too few were (under `minStatBattles`).
	 */
	sameTownHallThreeStarRate: number | null;
};
/**
 * Everything an API army's page shows about its battles (see `LiveMetaAPI.getArmyStats`), computed from the battles themselves.
 *
 * Its cards show a summary instead, see {@link LiveMetaListingStats}.
 *
 * NOTE: every count is over the window's pro battles of the whole archetype (which is what its rank is based on), unless it says otherwise.
 */
export type LiveMetaArmyStats = {
	townHall: number;
	status: 'candidate' | 'listed' | 'retired';
	statusChangedAt: Date;
	firstListedAt: Date | null;
	/** 1 is the best of its town hall, null when ineligible (or without battles in the window) */
	rank: number | null;
	maxListSize: number;
	windowDays: number;
	/** Choices on fewer battles than this are left out */
	minStatBattles: number;
	/** Battles counted per player (their most recent), see `LiveMetaConfig.maxBattlesPerPlayer` */
	maxBattlesPerPlayer: number;
	battles: number;
	threeStars: number;
	/** Its town hall's 3-star rate, over every counted battle of that town hall (0 to 1) - null when it has none */
	townHallThreeStarRate: number | null;
	/** Its share of its town hall's counted battles (0 to 1) - null when the town hall has none */
	usage: number | null;
	/**
	 * Whether its battles are all from Legend League (i.e. its town hall only counts battles there, see `proTierFloors`).
	 *
	 * Said beside the 3-star rate, as 3 stars are much harder to get there, so a rate looks low without it.
	 */
	legendLeague: boolean;
	/** Its battles against its own town hall */
	sameTownHall: { battles: number; threeStars: number };
	players: number;
	avgStars: number;
	/** Average destruction percentage (0 to 100) */
	avgDestruction: number;
	avgDurationSec: number;
	/** Its share of its town hall's battles (0 to 1) for each day of the window, oldest first, each over the week up to that day (fewer days, or none, while its town hall has few battles) */
	dailyUsage: number[];
	/** In a stable order (support troops, spells, siege, clan castle troops and spells, heroes, then per hero equipment and pet), only those on `minStatBattles` or more */
	choices: LiveMetaChoice[];
};
/**
 * A part of an army players pick per battle, e.g. a hero's equipment (see `analyseChoices`).
 */
export type LiveMetaChoice = {
	/** e.g. "troops", "heroes", "spells", "equipment:Barbarian King", "pet:Barbarian King", "siege", "clanCastle" or "clanCastleSpells" */
	key: string;
	/** Battles the choice applies to, e.g. those using the hero, or (for heroes and spells) deploying every one */
	battles: number;
	/** Most used first, only the most used few (always including the pick) */
	options: { key: string; names: string[]; battles: number; threeStars: number; players: number }[];
	/** The recommended option, null for clan castle troops (which aren't picked) */
	pick: string | null;
	/** Whether a battle can have several options at once (clan castle troops), so options don't add up to `battles` */
	multiple: boolean;
};
export type ArmyGuide = {
	id: number;
	textContent: string | null;
	youtubeUrl: string | null;
	createdTime: Date;
	updatedTime: Date;
};
export type ArmyComment = {
	id: number;
	comment: string;
	replyTo: number | null;
	username: string;
	createdBy: number;
	createdTime: Date;
	updatedTime: Date;
};
export type ArmyUnit = {
	id: number;
	unitId: number;
	home: UnitHome;
	amount: number;
};
export type ArmyEquipment = {
	id: number;
	equipmentId: number;
};
export type ArmyPet = {
	id: number;
	petId: number;
	hero: string;
};

export type StructuredArmyComment = ArmyComment & {
	replies: StructuredArmyComment[];
};

export class ArmyModel {
	public gameData: StaticGameData;

	/**
	 * Corresponding id in the armies table.
	 * May be undefined if not saved yet.
	 */
	public id?: number;
	public source: Army['source'] = 'user';
	public listingStats?: LiveMetaListingStats;
	public videoGuides = 0;
	public username?: string;
	public createdBy?: number;
	public createdTime?: Date;
	public updatedTime?: Date;

	public name = $state<string | null>(null);
	public townHall = $state(19);
	public units = $state<UnitModel[]>([]);
	public ccUnits = $state<UnitModel[]>([]);
	public pets = $state<PetModel[]>([]);
	public equipment = $state<EquipmentModel[]>([]);
	public guide = $state<GuideModel | null>(null);
	public hasGuide = $state(false);
	public tags = $state<string[]>([]);
	public banner = $state(BANNERS[Math.floor(Math.random() * BANNERS.length)]);
	public comments = $state<CommentModel[]>([]);
	public commentsCount = $state(0);
	public structuredComments = $state<StructuredArmyComment[]>([]);
	public votes = $state(0);
	public userVote = $state(0);
	public userBookmarked = $state(false);

	public pageViews = $state(0);
	public openLinkClicks = $state(0);
	public copyLinkClicks = $state(0);

	constructor(gameData: StaticGameData, data?: Partial<Army>) {
		this.gameData = gameData;

		// Set initial data. Normally I'd like to `this.foo = initial ?? default` but the default has
		// to be in the property declaration otherwise the $state becomes `| undefined` which is annoying.
		// Of course you could duplicate defaults again in constructor but that may just be confusing?

		this.id = data?.id;
		if (data?.source) {
			this.source = data.source;
		}
		this.listingStats = data?.listingStats;
		this.videoGuides = data?.videoGuides ?? 0;
		this.username = data?.username;
		this.createdBy = data?.createdBy;
		this.createdTime = data?.createdTime;
		this.updatedTime = data?.updatedTime;
		if (data?.name) {
			this.name = data.name;
		}
		if (data?.townHall) {
			this.townHall = data.townHall;
		}
		if (data?.units) {
			const units: UnitModel[] = [];
			const ccUnits: UnitModel[] = [];
			for (const unit of data.units) {
				const model = new UnitModel(this.gameData, unit);
				if (unit.home === 'armyCamp') {
					units.push(model);
				} else if (unit.home === 'clanCastle') {
					ccUnits.push(model);
				} else {
					throw new Error(`Unit home "${unit.home}" is not implemented`);
				}
			}
			this.units = units;
			this.ccUnits = ccUnits;
		}
		if (data?.pets) {
			this.pets = data.pets.map((pet) => new PetModel(this.gameData, pet));
		}
		if (data?.equipment) {
			this.equipment = data.equipment.map((eq) => new EquipmentModel(this.gameData, eq));
		}
		if (data?.guide) {
			this.guide = new GuideModel(this.gameData, data?.guide ?? undefined);
		}
		this.hasGuide = Boolean(data?.hasGuide);
		if (data?.tags) {
			this.tags = data?.tags;
		}
		if (data?.comments) {
			const comments = data.comments.map((c) => new CommentModel(this.gameData, c));
			this.comments = comments;
			this.structuredComments = CommentModel.structureComments(comments);
		}
		this.commentsCount = data?.commentsCount ?? 0;
		if (data?.banner) {
			this.banner = data.banner;
		}
		if (data?.votes !== undefined) {
			this.votes = data.votes;
		}
		if (data?.userVote !== undefined) {
			this.userVote = data.userVote;
		}
		if (data?.userBookmarked !== undefined) {
			this.userBookmarked = data.userBookmarked;
		}
		if (data?.pageViews !== undefined) {
			this.pageViews = data.pageViews;
		}
		if (data?.openLinkClicks !== undefined) {
			this.openLinkClicks = data.openLinkClicks;
		}
		if (data?.copyLinkClicks !== undefined) {
			this.copyLinkClicks = data.copyLinkClicks;
		}
	}

	public getSaveData() {
		return {
			id: this.id,
			name: this.name,
			townHall: this.townHall,
			units: this.allUnits.map((unit) => unit.getSaveData()),
			pets: this.pets.map((pet) => pet.getSaveData()),
			equipment: this.equipment.map((equipment) => equipment.getSaveData()),
			guide: this.guide ? this.guide.getSaveData() : null,
			tags: this.tags,
			banner: this.banner,
		};
	}

	public get allUnits() {
		return [...this.units, ...this.ccUnits];
	}

	public get capacity() {
		const { troopCapacity, spellCapacity, siegeCapacity } = this.thData;
		return { troops: troopCapacity, spells: spellCapacity, sieges: siegeCapacity };
	}

	public get ccCapacity() {
		const { ccTroopCapacity, ccSpellCapacity, ccSiegeCapacity } = this.thData;
		return { troops: ccTroopCapacity, spells: ccSpellCapacity, sieges: ccSiegeCapacity };
	}

	public get housingSpaceUsed() {
		return UnitModel.getTotals(this.units, this.townHall);
	}

	public get ccHousingSpaceUsed() {
		return UnitModel.getTotals(this.ccUnits, this.townHall);
	}

	public get thData() {
		return ArmyModel.requireTownHall(this.townHall, this.gameData);
	}

	public addUnit(unit: Unit, home: UnitHome, amount = 1) {
		const newUnit = new UnitModel(this.gameData, { unitId: unit.id, amount, home });
		const units = home === 'clanCastle' ? this.ccUnits : this.units;
		units.push(newUnit);
		return newUnit;
	}

	public addPet(pet: Pet, hero: string) {
		const newPet = new PetModel(this.gameData, { hero, petId: pet.id });
		this.pets.push(newPet);
		return newPet;
	}

	public addEquipment(equipment: Equipment) {
		const newEquipment = new EquipmentModel(this.gameData, { equipmentId: equipment.id });
		this.equipment.push(newEquipment);
		return newEquipment;
	}

	public addGuide() {
		this.guide = new GuideModel(this.gameData);
		this.hasGuide = true;
		return this.guide;
	}

	public decrementUnitAmount(name: string, housedIn: UnitHome) {
		const units = housedIn === 'clanCastle' ? this.ccUnits : this.units;
		const idx = units.findIndex((unit) => unit.info.name === name);
		if (idx === -1) {
			throw new Error(`Unit "${name}" does not exist in this army`);
		}
		if (units[idx].amount === 1) {
			units.splice(idx, 1);
		} else {
			units[idx].amount -= 1;
		}
	}

	public remove(name: string, housedIn: UnitHome) {
		const units = housedIn === 'clanCastle' ? this.ccUnits : this.units;
		const idx = units.findIndex((unit) => unit.info.name === name);
		if (idx === -1) {
			throw new Error(`Unit "${name}" does not exist in this army`);
		}
		units.splice(idx, 1);
	}

	public removePet(name: string) {
		const idx = this.pets.findIndex((p) => p.info.name === name);
		if (idx === -1) {
			throw new Error(`Pet "${name}" does not exist in this army`);
		}
		this.pets.splice(idx, 1);
	}

	public removeEquipment(name: string) {
		const idx = this.equipment.findIndex((p) => p.info.name === name);
		if (idx === -1) {
			throw new Error(`Equipment "${name}" does not exist in this army`);
		}
		this.equipment.splice(idx, 1);
	}

	public replacePet(name: string, replaceOnHero: string) {
		const selectedPet = this.pets.find((p) => p.info.name === name);
		if (!selectedPet) {
			throw new Error(`Pet "${name}" does not exist in this army`);
		}
		selectedPet.hero = replaceOnHero;
	}

	public removeGuide() {
		this.guide = null;
		this.hasGuide = false;
	}

	public hasHero(hero: string) {
		if (this.equipment.find((eq) => eq.info.hero === hero)) {
			return true;
		}
		if (this.pets.find((pet) => pet.hero === hero)) {
			return true;
		}
		return false;
	}

	/**
	 * This army's signature (its identity) - see {@link signature}.
	 */
	public getSignature() {
		const units = this.units.map((unit) => ({
			info: unit.info,
			amount: unit.amount,
			housingSpace: UnitModel.getHousingSpace(unit.info, unit.home, this.townHall, this.gameData),
		}));
		return signature({ units }, this.thData);
	}

	/**
	 * This army as a resolved share code, e.g. to compare it with battles (the reverse of {@link fromResolvedShareCode}).
	 */
	public toResolvedShareCode(): ResolvedShareCode {
		const resolveUnits = (units: UnitModel[]) => {
			return units.map((unit) => ({
				info: unit.info,
				amount: unit.amount,
				housingSpace: UnitModel.getHousingSpace(unit.info, unit.home, this.townHall, this.gameData),
			}));
		};
		const heroes = this.gameData.index.heroes.names.flatMap((name) => {
			const info = this.gameData.index.heroes.byName(name);
			if (!info || !this.hasHero(name)) {
				return [];
			}
			const pet = this.pets.find((pet) => pet.hero === name)?.info ?? null;
			const equipment = this.equipment.filter((eq) => eq.info.hero === name).map((eq) => eq.info);
			return [{ info, mode: null, pet, equipment }];
		});
		return { heroes, units: resolveUnits(this.units), ccUnits: resolveUnits(this.ccUnits) };
	}

	public getStats() {
		return {
			type: this.getArmyType(),
			hasClanCastle: this.ccUnits.length > 0,
			hasHeroes: this.gameData.index.heroes.names.some((hero) => this.hasHero(hero)),
			hasGuide: this.hasGuide,
		};
	}

	private getArmyType() {
		let airTotal = 0;
		let groundTotal = 0;

		// Do we want to exclude clan castle units?
		for (const unit of this.allUnits) {
			if (unit.info.type === 'Spell') {
				continue;
			}
			const weight = unit.amount * UnitModel.getHousingSpace(unit.info, unit.home, this.townHall, this.gameData);
			if (unit.info.isFlying) {
				airTotal += weight;
			} else {
				groundTotal += weight;
			}
		}

		// 0 is possible if for some reason user just made a spell-only army (not recommended...)
		const total = airTotal + groundTotal;
		const airRatio = total === 0 ? 0 : airTotal / total;

		// Type is air or ground if stat dominates by more than 60%
		if (airRatio > 0.6) return 'Air';
		if (airRatio < 0.4) return 'Ground';
		return 'Hybrid';
	}

	/**
	 * Builds an (unvalidated) army from a resolved share code (e.g. an imported army link or an API battle).
	 */
	public static fromResolvedShareCode(army: ResolvedShareCode, gameData: StaticGameData) {
		const model = new ArmyModel(gameData);

		for (const hero of army.heroes) {
			const heroName = hero.info.name;
			if (hero.pet) {
				model.addPet(hero.pet, heroName);
			}
			for (const eq of hero.equipment) {
				if (eq.hero !== heroName) {
					throw new Error(`Hero mismatch "${eq.hero}" and "${heroName}"`);
				}
				model.addEquipment(eq);
			}
		}
		for (const unit of army.ccUnits) {
			model.addUnit(unit.info, 'clanCastle', unit.amount);
		}
		for (const unit of army.units) {
			model.addUnit(unit.info, 'armyCamp', unit.amount);
		}

		// TODO: support multiple CCs in armies
		const firstSiege = model.units.find((u) => u.info.type === 'Siege');
		if (firstSiege) {
			model.units = model.units.filter((u) => u.info.type !== 'Siege' || u === firstSiege);
			firstSiege.amount = 1;
		}

		return model;
	}

	public static getMaxHeroLevel(hero: string, townHall: number, gameData: StaticGameData) {
		const thData = ArmyModel.requireTownHall(townHall, gameData);
		if (!gameData.index.heroes.byName(hero)) {
			return -1;
		}
		return thData.heroMaxLevels[hero] ?? -1;
	}

	public static requireTownHall(level: number, gameData: StaticGameData) {
		const th = gameData.index.townHalls.byLevel(level);
		if (!th) {
			throw new Error(`Expected town hall ${level}`);
		}
		return th;
	}
}

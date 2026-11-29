import { describe, it, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { ArmyModel } from '#models/Army.svelte.ts';
import { Server } from '#server/api/Server.ts';
import { MIN_SIMILARITY, WINDOW_DAYS, parseChannelInput } from '#server/api/VideoGuidesAPI.ts';
import { db } from '#server/db.ts';
import { analyseVideoArmy, armyDifferences, armySimilarity, extractShareCodes, titleTownHalls } from '#server/youtube/videoArmies.ts';
import { YouTubeAPI, parseDuration } from '#server/youtube/YouTubeAPI.ts';
import { parseShareCode, resolveShareCode, type ResolvedShareCode } from '#shared/shareCode.ts';
import { BANNERS, DAY } from '#shared/utils.ts';
import { assert, createReq, createUsers, mockFetch, mockResponse, USER, USER_ADMIN, type FetchCall } from '../testutil';

type FakeVideo = { id: string; channelId: string; title: string; description: string; publishedAt: Date };

// TH18 Dragon Rider + Dragon
const TH18_DRAGONS = 'h1p10e48_17-2m1p16e5_24-6p17e49_43-7p4e60_52i1x135-1x63-1x76-1x188d1x70-1x98u7x65-7x8-7x5-1x10-1x87-1x135-1x75s2x10-6x0-3x120';
// The same army with the Lavaloon Puppet (and other equipment), a Clone for 3 Lightning, and another clan castle
const TH18_DRAGONS_LAVALOON = 'h1p10e48_17-2m1p16e4_41-6p17e49_43-7p4e60_53i1x188-1x58-1x135-1x76d2x98u7x8-7x65-7x5-1x10-1x87-1x135-1x75s1x16-2x10-3x0-3x120';
// TH3 Giant + Archer, without filling the camps
const TH3_GIANT_ARCHER = 'i1x23u1x0-23x1-8x3-3x4';

const CHANNEL_ID = 'UCtestTestTestTestTest01';
const UPLOADS_ID = 'UUtestTestTestTestTest01';

const TH18 = { troopCapacity: 352 };

describe('YouTube guides', function () {
	let server: Server;

	beforeAll(async function () {
		server = new Server(db);
		await server.init();
		await createUsers(server);
	});

	afterAll(async function () {
		await server.dispose();
	});

	function armyLink(shareCode: string, path = 'en') {
		return `https://link.clashofclans.com/${path}?action=CopyArmy&army=${shareCode}`;
	}

	function resolve(shareCode: string, townHall = 18): ResolvedShareCode {
		return resolveShareCode(parseShareCode(shareCode), server.gameData, townHall).army!;
	}

	/** The army with `amount` of one unit swapped for another (by name) */
	function swap(army: ResolvedShareCode, from: string, to: string, amount: number): ResolvedShareCode {
		const info = server.gameData.index.units.byName(to)!;
		const units = army.units.map((u) => (u.info.name === from ? { ...u, amount: u.amount - amount } : u)).filter((u) => u.amount > 0);
		return { ...army, units: [...units, { info, amount, housingSpace: info.housingSpace }] };
	}

	describe('Army links', function () {
		it('should find every army link in a description', function () {
			const description = [
				`Army: ${armyLink(TH18_DRAGONS, 'en/')}`,
				`Again: ${armyLink(TH18_DRAGONS)}`,
				`(LavaLoon version: ${armyLink(TH18_DRAGONS_LAVALOON, 'de')})`,
				'Base: https://link.clashofclans.com/en?action=OpenLayout&id=TH18%3AHV%3AAAAA',
				'Discord: https://discord.gg/test - https://bit.ly/abc',
			].join('\n');
			assert.deepEqual(extractShareCodes(description), [TH18_DRAGONS, TH18_DRAGONS_LAVALOON]);
			assert.deepEqual(extractShareCodes('No links here'), []);
		});

		it('should find town halls named in a title', function () {
			assert.deepEqual(titleTownHalls('Best TH17 Attack Strategy!', server.gameData), [17]);
			assert.deepEqual(titleTownHalls('Fireball Smashes Town Hall 19s', server.gameData), [19]);
			assert.deepEqual(titleTownHalls('Can a TH14 Get 3 Stars Against TH17s?', server.gameData), [14, 17]);
			assert.deepEqual(titleTownHalls('th 18 attack', server.gameData), [18]);
			assert.deepEqual(titleTownHalls('Best Attack Strategy at Every Town Hall', server.gameData), []);
			assert.deepEqual(titleTownHalls('TH99 and 3 stars', server.gameData), []);
		});

		it("should work out an army's town hall from its title, then how full it is", function () {
			const townHalls = (shareCode: string, title: string) => analyseVideoArmy(shareCode, title, server.gameData).map((a) => a.townHall);

			const [titled] = analyseVideoArmy(TH18_DRAGONS, 'This TH18 Air Attack CRUSHES Bases!', server.gameData);
			assert.strictEqual(titled.townHall, 18);
			assert.match(titled.signature, /^v\d+:th18:/);
			assert.deepEqual(townHalls(TH18_DRAGONS, 'This TH18 Air Attack CRUSHES Bases!'), [18]);

			// TH19's troop capacity is the same, so it's valid (and full) there too
			assert.deepEqual(townHalls(TH18_DRAGONS, 'Town Hall 19 air attack'), [19]);

			// Nearly full at TH18 and up, and just as full at TH19 (the same troop capacity), so either
			const untitled = analyseVideoArmy(TH18_DRAGONS, 'My favourite army', server.gameData);
			assert.deepEqual(
				untitled.map((a) => a.townHall),
				[18, 19]
			);
			assert.match(untitled[1].signature, /^v\d+:th19:/);

			// A title naming a town hall it isn't valid at is ignored
			assert.deepEqual(townHalls(TH18_DRAGONS, 'TH5 army'), [18, 19]);

			// Not filling the camps anywhere, so the lowest it's valid at
			assert.deepEqual(townHalls(TH3_GIANT_ARCHER, 'Best Attack Strategy at Every Town Hall'), [3]);
		});

		it("should leave armies it can't understand without a town hall", function () {
			assert.deepEqual(analyseVideoArmy('u1x9999', 'TH18', server.gameData), []);
			assert.deepEqual(analyseVideoArmy('zzz', 'TH18', server.gameData), []);
			// Too big for any army camp
			assert.deepEqual(analyseVideoArmy('u999x1', 'TH18', server.gameData), []);
		});

		it('should score the same army as 1, and a variant lower', function () {
			const army = resolve(TH18_DRAGONS);
			const variant = resolve(TH18_DRAGONS_LAVALOON);

			assert.strictEqual(armySimilarity(army, army, TH18), 1);

			const similarity = armySimilarity(army, variant, TH18);
			assert.isAbove(similarity, 0.5);
			assert.isBelow(similarity, 1);
			assert.closeTo(armySimilarity(variant, army, TH18), similarity, 1e-9);
		});

		it('should score the same army as 1 when it has little support, and a small difference in it as small', function () {
			const army = resolve(TH18_DRAGONS);
			// Only the core troops and 2 Balloons (10 housing), well under the support floor
			const units = army.units
				.filter((u) => u.info.type !== 'Troop' || ['Dragon', 'Dragon Rider', 'Balloon'].includes(u.info.name))
				.map((u) => (u.info.name === 'Balloon' ? { ...u, amount: 2 } : u));
			const littleSupport = { ...army, units };
			assert.strictEqual(armySimilarity(littleSupport, littleSupport, TH18), 1);

			const oneBalloon = { ...army, units: units.map((u) => (u.info.name === 'Balloon' ? { ...u, amount: 1 } : u)) };
			assert.isAbove(armySimilarity(littleSupport, oneBalloon, TH18), 0.9);
		});

		it('should only compare optional parts both armies have, but always compare troops and spells', function () {
			const army = resolve(TH18_DRAGONS);

			// e.g. a community army without heroes or a clan castle
			const noExtras = { ...army, heroes: [], ccUnits: [] };
			assert.strictEqual(armySimilarity(army, noExtras, TH18), 1);

			const noSpells = { ...army, units: army.units.filter((u) => u.info.type !== 'Spell') };
			assert.isBelow(armySimilarity(army, noSpells, TH18), 1);
		});

		it('should only compare support troops, as core troops always match', function () {
			const army = resolve(TH18_DRAGONS);
			const dragons = army.units.find((u) => u.info.name === 'Dragon')!;

			// One fewer Dragon (a core troop) for Balloons (a support troop) is a support troop difference
			const lessCore = swap(army, 'Dragon', 'Balloon', dragons.housingSpace / server.gameData.index.units.byName('Balloon')!.housingSpace);
			assert.isBelow(armySimilarity(army, lessCore, TH18), 1);

			// Swapping a support troop costs more than swapping 2 of 11 spell slots
			const spells = army.units.find((u) => u.info.type === 'Spell' && u.housingSpace === 1 && u.amount >= 2)!;
			const otherSpell = server.gameData.unitsByType.Spell.find((u) => u.housingSpace === 1 && !army.units.some((a) => a.info.name === u.name))!;
			const swappedSpells = swap(army, spells.info.name, otherSpell.name, 2);
			const balloons = army.units.find((u) => u.info.name === 'Balloon')!;
			const swappedSupport = swap(army, 'Balloon', 'Minion', balloons.amount);
			assert.isBelow(armySimilarity(army, swappedSupport, TH18), armySimilarity(army, swappedSpells, TH18));
		});

		it('should list what an army has more and fewer of', function () {
			const army = resolve(TH18_DRAGONS);
			const moreBalloons = { ...army, units: army.units.map((u) => (u.info.name === 'Balloon' ? { ...u, amount: u.amount + 2 } : u)) };

			assert.deepEqual(armyDifferences(army, army, TH18), { more: [], fewer: [], extras: [] });
			assert.deepEqual(armyDifferences(moreBalloons, army, TH18), { more: ['2 Balloon'], fewer: [], extras: [] });
			assert.deepEqual(armyDifferences(army, moreBalloons, TH18), { more: [], fewer: ['2 Balloon'], extras: [] });

			const { more, fewer } = armyDifferences(resolve(TH18_DRAGONS_LAVALOON), army, TH18);
			assert.include(more, 'Lavaloon Puppet');
			assert.include(fewer, 'Life Gem');
			// The clan castle is listed last
			assert.isTrue([...more, ...fewer].some((item) => item.startsWith('CC: ')));
			for (const list of [more, fewer]) {
				const firstCC = list.findIndex((item) => item.startsWith('CC: '));
				if (firstCC !== -1) {
					assert.isTrue(list.slice(firstCC).every((item) => item.startsWith('CC: ')));
				}
			}
		});

		it('should list the parts a video army has that an army leaves out', function () {
			const army = resolve(TH18_DRAGONS);
			const noExtras = { ...army, heroes: [], ccUnits: [] };

			const { more, fewer, extras } = armyDifferences(army, noExtras, TH18);
			assert.deepEqual([...more, ...fewer], []);
			assert.includeMembers(extras, ['hero equipment', 'a clan castle']);
			assert.deepEqual(armyDifferences(noExtras, army, TH18).extras, []);
		});

		it('should compare pets by the hero they go with', function () {
			const army = resolve(TH18_DRAGONS);
			const withPet = army.heroes.filter((hero) => hero.pet);
			assert.isAtLeast(withPet.length, 2);
			// Swap the first two heroes' pets
			const [first, second] = withPet;
			const swapped = {
				...army,
				heroes: army.heroes.map((hero) => {
					if (hero === first) return { ...hero, pet: second.pet };
					if (hero === second) return { ...hero, pet: first.pet };
					return hero;
				}),
			};
			assert.isBelow(armySimilarity(army, swapped, TH18), 1);
			assert.include(armyDifferences(swapped, army, TH18).more, `${second.pet!.name} (${first.info.name})`);
		});
	});

	it('should parse video durations', function () {
		assert.strictEqual(parseDuration('PT1H2M3S'), 3723);
		assert.strictEqual(parseDuration('PT45S'), 45);
		assert.strictEqual(parseDuration('P1DT1M'), 86_460);
		assert.strictEqual(parseDuration('P0D'), 0);
		assert.strictEqual(parseDuration('random'), 0);
	});

	it('should parse channels from URLs, handles and IDs', function () {
		assert.deepEqual(parseChannelInput('https://www.youtube.com/@JudoSloth'), { handle: 'JudoSloth' });
		assert.deepEqual(parseChannelInput('youtube.com/@JudoSloth/videos'), { handle: 'JudoSloth' });
		assert.deepEqual(parseChannelInput('https://www.youtube.com/channel/UC85aYbNSFjsJdxfpxgQr8tA'), { id: 'UC85aYbNSFjsJdxfpxgQr8tA' });
		assert.deepEqual(parseChannelInput('UC85aYbNSFjsJdxfpxgQr8tA'), { id: 'UC85aYbNSFjsJdxfpxgQr8tA' });
		assert.deepEqual(parseChannelInput('@itzueng-clashofclans'), { handle: 'itzueng-clashofclans' });
		assert.deepEqual(parseChannelInput('JudoSloth'), { handle: 'JudoSloth' });
		assert.isNull(parseChannelInput('https://www.youtube.com/watch?v=dQw4w9WgXcQ'));
		assert.isNull(parseChannelInput('not a handle'));
	});

	describe('Scanning and matching', function () {
		const NOW = new Date();

		/** What the fake YouTube API has, changed by tests */
		let videos: FakeVideo[];
		/** Fails every playlist request with this reason, if set */
		let playlistFailure: string | null;
		/** Status YouTube's image server responds to avatars with */
		let avatarStatus = 200;

		let calls: FetchCall[];

		let sameArmyId: number;
		let otherArmyId: number;

		function respond(call: FetchCall) {
			const url = new URL(call.url);
			const params = url.searchParams;
			const endpoint = url.pathname.split('/').pop();

			if (url.hostname === 'yt3.ggpht.com') {
				if (avatarStatus !== 200) {
					return new Response('<html>Too many requests</html>', {
						status: avatarStatus,
						headers: { 'content-type': 'text/html' },
					});
				}
				return new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/jpeg' } });
			}

			switch (endpoint) {
				case 'channels': {
					const ids = params.get('id')?.split(',') ?? [];
					const found = ids.includes(CHANNEL_ID) || params.get('forHandle') === 'TestCreator';
					if (!found) {
						return mockResponse(200, { items: [] });
					}
					const items = [
						{
							id: CHANNEL_ID,
							snippet: { title: 'Test Creator', customUrl: '@testcreator', thumbnails: { default: { url: 'https://yt3.ggpht.com/test' } } },
							contentDetails: { relatedPlaylists: { uploads: UPLOADS_ID } },
						},
					];
					return mockResponse(200, { items });
				}
				case 'playlistItems': {
					if (playlistFailure) {
						return mockResponse(403, { error: { code: 403, message: 'Quota exceeded', errors: [{ reason: playlistFailure }] } });
					}
					// Two pages, to check paging
					const uploads = videos.toSorted((a, b) => +b.publishedAt - +a.publishedAt);
					const page = params.get('pageToken') === 'page-2' ? uploads.slice(2) : uploads.slice(0, 2);
					const items = page.map((video) => ({ contentDetails: { videoId: video.id, videoPublishedAt: video.publishedAt.toISOString() } }));
					return mockResponse(200, { items, nextPageToken: params.get('pageToken') ? undefined : 'page-2' });
				}
				case 'videos': {
					const ids = params.get('id')!.split(',');
					const items = videos
						.filter((video) => ids.includes(video.id))
						.map((video) => {
							return {
								id: video.id,
								snippet: { channelId: video.channelId, title: video.title, description: video.description, publishedAt: video.publishedAt.toISOString() },
								contentDetails: { duration: 'PT12M30S' },
								statistics: { viewCount: '12345' },
							};
						});
					return mockResponse(200, { items });
				}
				default:
					return mockResponse(404, {});
			}
		}

		function video(id: string, title: string, shareCodes: string[], ageDays: number): FakeVideo {
			const description = `Thanks for watching\n${shareCodes.map((code) => `Army: ${armyLink(code)}`).join('\n')}`;
			return { id, channelId: CHANNEL_ID, title, description, publishedAt: new Date(+NOW - ageDays * DAY) };
		}

		async function saveArmy(shareCode: string, name: string) {
			const model = ArmyModel.fromResolvedShareCode(resolve(shareCode), server.gameData);
			model.townHall = 18;
			const data = { ...model.getSaveData(), name, banner: BANNERS[0], tags: [], guide: null };
			return server.army.saveArmy(createReq(USER, server), data);
		}

		async function cleanUp() {
			await server.db.deleteFrom('youtube_channels').execute();
			await server.db.deleteFrom('armies').where('createdBy', '=', USER.id).execute();
		}

		beforeAll(async function () {
			await cleanUp();

			server.youtubeAPI = new YouTubeAPI({ key: 'test-key', retryDelay: 1 });
			videos = [
				video('vidDragons1', 'This TH18 Air Attack CRUSHES Bases!', [TH18_DRAGONS], 1),
				video('vidLavaloon', 'TH18 Dragons get even stronger with the Lavaloon Puppet', [TH18_DRAGONS_LAVALOON], 2),
				video('vidNoArmy01', 'TH18 base layouts', [], 3),
				// Out of the window, where scanning stops
				video('vidTooOld01', 'An old TH18 attack', [TH18_DRAGONS], WINDOW_DAYS + 1),
			];
			playlistFailure = null;
			calls = mockFetch(respond);

			sameArmyId = await saveArmy(TH18_DRAGONS, 'Same dragons');
			// Different core troops, so never matched
			otherArmyId = await saveArmy(
				'h0p9e14_32-1p16e16_48-2p7e19_4-7p4e52_60i2x5-3x58d1x53-1x70u3x12-5x7-2x58-5x80-1x135-1x97-1x109-1x5-3x28-3x1s2x109-1x120-2x2-1x35-1x98-1x5',
				'Other army'
			);
		});

		afterEach(function () {
			playlistFailure = null;
		});

		afterAll(async function () {
			vi.unstubAllGlobals();
			await cleanUp();
		});

		it('should let admins add a channel', async function () {
			const add = (data: unknown, user = USER_ADMIN) => {
				const req = createReq(user, server);
				return server.videoGuides.addChannel(req, data);
			};

			await assert.throwsAsync(() => add({ channel: '@TestCreator' }, USER));
			await assert.throwsAsync(() => add({ channel: 'https://example.com' }));

			const channel = await add({ channel: 'https://www.youtube.com/@TestCreator' });
			assert.deepEqual(channel, { id: CHANNEL_ID, title: 'Test Creator' });

			await assert.throwsAsync(async () => {
				await add({ channel: CHANNEL_ID });
			}, '"Test Creator" is already added');

			const row = await server.db.selectFrom('youtube_channels').where('id', '=', CHANNEL_ID).selectAll().executeTakeFirstOrThrow();
			assert.include(row, { handle: 'testcreator', title: 'Test Creator', uploadsPlaylistId: UPLOADS_ID, addedBy: USER_ADMIN.id });
		});

		it('should store the uploads and match them to armies with the same signature', async function () {
			const run = await server.videoGuides.run(NOW);
			assert.isNull(run.error);

			const stored = await server.db.selectFrom('youtube_videos').select(['id', 'durationSec', 'viewCount']).orderBy('id').execute();
			assert.deepEqual(stored, [
				{ id: 'vidDragons1', durationSec: 750, viewCount: 12345 },
				{ id: 'vidLavaloon', durationSec: 750, viewCount: 12345 },
				{ id: 'vidNoArmy01', durationSec: 750, viewCount: 12345 },
			]);

			const videoArmies = await server.db.selectFrom('youtube_video_armies').select(['videoId', 'shareCode']).orderBy('videoId').execute();
			assert.deepEqual(videoArmies, [
				{ videoId: 'vidDragons1', shareCode: TH18_DRAGONS },
				{ videoId: 'vidLavaloon', shareCode: TH18_DRAGONS_LAVALOON },
			]);
			assert.strictEqual(run.videoArmies, 2);

			const army = await server.army.getArmy(createReq(USER, server), sameArmyId);
			const guides = await server.videoGuides.getArmyGuides(army!);
			assert.deepEqual(
				guides.map((guide) => guide.videoId),
				['vidDragons1', 'vidLavaloon']
			);
			assert.strictEqual(guides[0].similarity, 1);
			assert.deepEqual(guides[0].differences, { more: [], fewer: [], extras: [] });
			assert.isAtLeast(guides[1].similarity, MIN_SIMILARITY);
			assert.isBelow(guides[1].similarity, 1);
			assert.include(guides[1].differences.more, 'Lavaloon Puppet');
			assert.include(guides[1], { title: 'TH18 Dragons get even stronger with the Lavaloon Puppet', shareCode: TH18_DRAGONS_LAVALOON, hidden: false });
			assert.include(guides[1].channel, {
				id: CHANNEL_ID,
				title: 'Test Creator',
				handle: 'testcreator',
				avatarUrl: `/api/videos/channels/${CHANNEL_ID}/avatar`,
			});

			const otherArmy = await server.army.getArmy(createReq(USER, server), otherArmyId);
			const otherGuides = await server.videoGuides.getArmyGuides(otherArmy!);
			assert.deepEqual(otherGuides, []);
		});

		it('should show how many videos an army has on its card', async function () {
			const { armies } = await server.army.getArmies(createReq(USER, server), { ids: [sameArmyId, otherArmyId] });
			const same = armies.find((army) => army.id === sameArmyId)!;
			const other = armies.find((army) => army.id === otherArmyId)!;
			assert.strictEqual(same.videoGuides, 2);
			assert.strictEqual(other.videoGuides, 0);
		});

		it('should include armies with videos in the guide filter', async function () {
			const { armies } = await server.army.getArmies(createReq(USER, server), { ids: [sameArmyId, otherArmyId], hasGuide: true });
			assert.deepEqual(
				armies.map((army) => army.id),
				[sameArmyId]
			);
		});

		it('should match a video army at every town hall it fills just as well', async function () {
			// The same army saved at TH19, which has the same troop capacity as TH18 (the titles name TH18 though)
			const model = ArmyModel.fromResolvedShareCode(resolve(TH18_DRAGONS, 19), server.gameData);
			model.townHall = 19;
			const th19ArmyId = await server.army.saveArmy(createReq(USER, server), {
				...model.getSaveData(),
				name: 'TH19 dragons',
				banner: BANNERS[0],
				tags: [],
				guide: null,
			});

			videos.push(video('vidUntitled', 'My favourite army', [TH18_DRAGONS], 0));
			await server.videoGuides.run(NOW);

			const req = createReq(USER, server);
			const th19Guides = await server.videoGuides.getArmyGuides((await server.army.getArmy(req, th19ArmyId))!);
			assert.deepEqual(
				th19Guides.map((guide) => guide.videoId),
				['vidUntitled']
			);
			const th18Guides = await server.videoGuides.getArmyGuides((await server.army.getArmy(req, sameArmyId))!);
			assert.include(
				th18Guides.map((guide) => guide.videoId),
				'vidUntitled'
			);

			// Back to how the rest expect
			videos = videos.filter((v) => v.id !== 'vidUntitled');
			await server.db.deleteFrom('youtube_videos').where('id', '=', 'vidUntitled').execute();
			await server.db.deleteFrom('armies').where('id', '=', th19ArmyId).execute();
			await server.videoGuides.match();
		});

		it('should find armies by signature', async function () {
			const req = createReq(USER, server);
			const same = (await server.army.getArmy(req, sameArmyId))!;
			const { armies } = await server.army.getArmies(req, { signatures: [same.signature!], source: 'any' });
			assert.include(
				armies.map((army) => army.id),
				sameArmyId
			);
			assert.notInclude(
				armies.map((army) => army.id),
				otherArmyId
			);
		});

		it('should only list new uploads on later runs', async function () {
			const before = calls.length;
			const run = await server.videoGuides.run(NOW);
			assert.strictEqual(run.newVideos, 0);
			// Stopped at the first page, as its first video is stored
			const playlistRequests = calls.slice(before).filter((call) => call.url.includes('/playlistItems'));
			assert.lengthOf(playlistRequests, 1);
		});

		it('should let admins hide a video, keeping it hidden after later runs', async function () {
			const hide = (hidden: boolean, user = USER_ADMIN) => {
				const req = createReq(user, server);
				return server.videoGuides.setHidden(req, { videoId: 'vidLavaloon', armyId: sameArmyId, hidden });
			};

			await assert.throwsAsync(() => hide(true, USER));

			await hide(true);
			await server.videoGuides.run(NOW);

			const army = (await server.army.getArmy(createReq(USER, server), sameArmyId))!;
			assert.deepEqual(
				(await server.videoGuides.getArmyGuides(army)).map((guide) => guide.videoId),
				['vidDragons1']
			);
			const forAdmins = await server.videoGuides.getArmyGuides(army, { includeHidden: true });
			assert.deepEqual(
				forAdmins.map((guide) => [guide.videoId, guide.hidden]),
				[
					['vidDragons1', false],
					['vidLavaloon', true],
				]
			);
			assert.strictEqual(army.videoGuides, 1);

			await hide(false);
			assert.lengthOf(await server.videoGuides.getArmyGuides(army), 2);
		});

		it('should give admins an overview, with links not shown on any army', async function () {
			await assert.throwsAsync(() => server.videoGuides.getOverview(createReq(USER, server)));

			// A TH18 army no army has the core troops of
			videos.push(
				video(
					'vidUnmatch1',
					'TH18 Super Yeti',
					['h0p10e14_32-1p9e39_48-2p16e19_24-7p4e52_59i1x135-2x5-3x58-1x188d2x98u3x58-7x147-3x123-1x28-1x82-1x52-1x75-1x87s6x0-2x10-1x98-1x9'],
					0
				)
			);
			await server.videoGuides.run(NOW);

			const overview = await server.videoGuides.getOverview(createReq(USER_ADMIN, server));
			assert.isTrue(overview.hasKey);
			assert.lengthOf(overview.channels, 1);
			assert.include(overview.channels[0], { id: CHANNEL_ID, videos: 4, withArmies: 3, armies: 3, shown: 2, addedBy: USER_ADMIN.username });
			assert.lengthOf(overview.unmatched, 1);
			assert.include(overview.unmatched[0], { videoId: 'vidUnmatch1', bestSimilarity: null });
			assert.deepEqual(overview.unmatched[0].townHalls, [18]);
			assert.isString(overview.unmatched[0].name);
		});

		it('should refresh videos, removing links taken out of descriptions and videos gone from YouTube', async function () {
			const later = new Date(+NOW + 26 * DAY);
			videos = videos.filter((v) => v.id !== 'vidNoArmy01');

			const lavaLoonVid = videos.find((v) => v.id === 'vidLavaloon')!;
			lavaLoonVid.description = 'Links coming soon!';

			const run = await server.videoGuides.run(later);
			assert.strictEqual(run.removedVideos, 1);
			assert.isAtLeast(run.refreshedVideos, 3);

			const stored = await server.db.selectFrom('youtube_videos').select('id').orderBy('id').execute();
			assert.deepEqual(
				stored.map((row) => row.id),
				['vidDragons1', 'vidLavaloon', 'vidUnmatch1']
			);

			const army = (await server.army.getArmy(createReq(USER, server), sameArmyId))!;
			assert.deepEqual(
				(await server.videoGuides.getArmyGuides(army)).map((guide) => guide.videoId),
				['vidDragons1']
			);
		});

		it('should still match when YouTube fails (e.g. the quota is used up)', async function () {
			playlistFailure = 'quotaExceeded';
			const run = await server.videoGuides.run(NOW);
			assert.match(run.error!, /quota/i);
			assert.isAbove(run.matches, 0);
		});

		it('should show a creator linking the same army in more than one video only once, with the newest', async function () {
			// Newer than every other upload, so listed first
			videos.push(video('vidDragons2', 'TH18 dragons, part 2', [TH18_DRAGONS], -0.01));
			await server.videoGuides.run(NOW);

			const army = (await server.army.getArmy(createReq(USER, server), sameArmyId))!;
			assert.deepEqual(
				(await server.videoGuides.getArmyGuides(army)).map((guide) => guide.videoId),
				['vidDragons2']
			);
			assert.strictEqual(army.videoGuides, 1);
		});

		it('should list a video linking more than one army like it once, counting it once on cards too', async function () {
			// Two variants of the same army, both like the army
			const fewerBalloons = TH18_DRAGONS.replace('7x5-', '6x5-');
			videos.push(video('vidVariants', 'TH18 dragons, two ways', [TH18_DRAGONS_LAVALOON, fewerBalloons], -0.02));
			await server.videoGuides.run(NOW);

			const army = (await server.army.getArmy(createReq(USER, server), sameArmyId))!;
			const guides = await server.videoGuides.getArmyGuides(army);
			assert.deepEqual(
				guides.map((guide) => guide.videoId),
				['vidDragons2', 'vidVariants']
			);
			// The most similar of its two
			assert.strictEqual(guides[1].shareCode, fewerBalloons);
			assert.strictEqual(army.videoGuides, guides.length);
		});

		it('should delete videos once out of the window', async function () {
			const outOfWindow = new Date(+NOW + (WINDOW_DAYS + 5) * DAY);
			const run = await server.videoGuides.run(outOfWindow);
			assert.isAtLeast(run.removedVideos, 3);

			const stored = await server.db.selectFrom('youtube_videos').select('id').execute();
			assert.deepEqual(stored, []);
		});

		it("should serve creators' avatars, downloading them once, and retrying later when YouTube fails", async function () {
			const avatarCalls = () => {
				return calls.filter((call) => call.url.startsWith('https://yt3.ggpht.com/')).length;
			};

			const now = Date.now();

			const avatar = await server.videoGuides.getChannelAvatar(CHANNEL_ID, now);
			assert.deepEqual(avatar, { body: new Uint8Array([1, 2, 3]), contentType: 'image/jpeg' });
			const downloads = avatarCalls();
			assert.deepEqual(await server.videoGuides.getChannelAvatar(CHANNEL_ID, now + 1000), avatar);
			assert.strictEqual(avatarCalls(), downloads);

			// Throttled once the cached one expires (an HTML page, which browsers would block)
			avatarStatus = 429;
			const later = now + 2 * DAY;
			assert.isNull(await server.videoGuides.getChannelAvatar(CHANNEL_ID, later));
			// Not tried again straight away
			assert.isNull(await server.videoGuides.getChannelAvatar(CHANNEL_ID, later + 1000));
			assert.strictEqual(avatarCalls(), downloads + 1);

			avatarStatus = 200;
			assert.deepEqual(await server.videoGuides.getChannelAvatar(CHANNEL_ID, later + DAY / 2), avatar);

			assert.isNull(await server.videoGuides.getChannelAvatar('UCnotAChannelNotAChannel1'));
			assert.strictEqual(avatarCalls(), downloads + 2);
		});

		it('should let admins remove a channel', async function () {
			const remove = (user = USER_ADMIN) => {
				const req = createReq(user, server);
				return server.videoGuides.removeChannel(req, { id: CHANNEL_ID });
			};
			await assert.throwsAsync(() => remove(USER));

			await remove();
			const channels = await server.db.selectFrom('youtube_channels').select('id').execute();
			assert.deepEqual(channels, []);
		});
	});
});

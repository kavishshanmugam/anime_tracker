// Tests for playing the user's own files from Jellyfin: matching a library row to a Jellyfin item, choosing the stream,
// that the API key never reaches an address or the renderer, where the Authorization header may be added, resume,
// the playback reports, the per-install device id, and where "Watch" leads. Stubbed fetch only — no server is contacted.
// Fixtures are written from Jellyfin's server source, release 10.10 (BaseItemDto, UserDto, PlaybackInfoResponse,
// MediaSourceInfo, MediaStream, PlaybackProgressInfo). Run: npm run test:play
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAnimeRow, getAppState, initDatabase, registerAllHandlers, setAppState, setTvdbId } from '../electron/database'
import { deviceId, jellyfinAuth, loadConfig, registerServerHandlers, saveService, type ServerConfig } from '../electron/home-server'
import { DEFAULT_TRACK_PREFS, chooseTracks, langCode, parseTrackPrefs, type MediaTrack, type TrackPrefs } from '../src/lib/tracks'
import { DEVICE_PROFILE, WATCHED_AT as MAIN_WATCHED_AT, checkCaps, checkReport, conversion, deviceProfile, chooseStream, findEpisode, guid, mapJfEpisodes, mapLibrary, mapTracks, mapUsers, pickUser, registerPlayHandlers, reportBody, resumeChoice, streamAuth, streamHeaders, webUrl } from '../electron/jellyfin-play'
import { airedCount, airedKnown, nextIsOut } from '../src/lib/episodes'
import { completionTotal } from '../src/lib/media'
import { RESUME_DONE_AT, STARTED_AFTER, WATCHED_AT, isWatched, resumeDone, retryConverted } from '../src/lib/player'
import { recordStarted, recordWatched } from '../src/lib/progress'
import { checkLocal, hasLocal, serverConfigChanged } from '../src/lib/server'
import { missingFileRoute, watchPath } from '../src/lib/watch'

let passed = 0, failed = 0
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
}

const KEY = 'fedcba9876543210fedcba9876543210'
const BASE = 'http://192.168.1.50:8096'
const CFG: ServerConfig = { jellyfin: { url: BASE, key: KEY } }
const DEVICE = '3f2b8c1e-5a4d-4e6f-9a7b-0c1d2e3f4a5b'
const id = (c: string) => c.repeat(32)
const USER = id('1'), USER2 = id('2'), MOVIE = id('a'), MOVIE_DUP = id('b'), SHOW = id('c'), ANIME = id('d'), HEVC = id('e'), PGS = id('f')
const TWO_A = 'ab'.repeat(16), TWO_B = 'cd'.repeat(16) // one movie twice: the first copy has to be converted, the second plays as it is
const TICKS = 10_000_000

// ---------------------------------------------------------------- fixtures

const item = (Id: string, Type: string, Name: string, ProviderIds: any, extra: any = {}) => ({ Id, Type, Name, ProviderIds, ServerId: 'x', IsFolder: Type === 'Series', UserData: { PlaybackPositionTicks: 0, PlayCount: 0, IsFavorite: false, Played: false, Key: 'k' }, RunTimeTicks: 8340 * TICKS, ...extra })
const ITEMS = { TotalRecordCount: 0, StartIndex: 0, Items: [
  item(MOVIE, 'Movie', 'Fight Club', { Tmdb: '550', Imdb: 'tt0137523' }, { UserData: { PlaybackPositionTicks: 1200 * TICKS, Played: false } }),
  item(MOVIE_DUP, 'Movie', 'Fight Club (4K)', { Tmdb: '550' }), // the same movie a second time
  item(HEVC, 'Movie', 'Dune: Part Two', { tmdb: '693134' }), // provider names in another case
  item(PGS, 'Movie', 'Only HLS', { Tmdb: '9001' }),
  item(TWO_A, 'Movie', 'Oppenheimer (4K HEVC)', { Tmdb: '7777' }), item(TWO_B, 'Movie', 'Oppenheimer (1080p)', { Tmdb: '7777' }),
  item(SHOW, 'Series', 'Severance', { Tvdb: '371980', Tmdb: '95396' }),
  item(ANIME, 'Series', 'Jujutsu Kaisen', { Tvdb: '377543' }),
  // hostile / malformed
  item('../../Users', 'Movie', 'Bad id', { Tmdb: '1' }), item(id('9'), 'Movie', 'Bad provider', { Tmdb: '2; DROP' }), item(id('8'), 'Movie', 'Number id', { Tmdb: 3 }),
  item(id('7'), 'Movie', 'No ids', null), item(id('6'), 'Movie', 'Ids are a string', 'Tmdb=4'), item(id('5'), 'BoxSet', 'Not a movie', { Tmdb: '5' }), item(id('4'), 'Movie', '', { Tmdb: '6' }),
  item(id('3'), 'Movie', 'Huge id', { Tmdb: '99999999999' }), null, 7, 'x', { Id: id('0'), Type: 'Movie', Name: 'Zero', ProviderIds: { Tmdb: '0' } },
] }
const epItem = (n: number, season: number, episode: number, extra: any = {}) => item(guid(`${String(season).padStart(2, '0')}${String(episode).padStart(2, '0')}${'0'.repeat(27)}${n}`)!, 'Episode', `E${episode}`, {}, { ParentIndexNumber: season, IndexNumber: episode, LocationType: 'FileSystem', RunTimeTicks: 1440 * TICKS, ...extra })
const SHOW_EPS = { Items: [epItem(1, 1, 1), epItem(2, 1, 2, { IndexNumberEnd: 3 }), epItem(3, 2, 1), epItem(4, 1, 9, { LocationType: 'Virtual' }), { Id: 'nope', ParentIndexNumber: 1, IndexNumber: 4 }, null] }
const ANIME_EPS = { Items: [epItem(5, 2, 3, { UserData: { PlaybackPositionTicks: 600 * TICKS, Played: false } }), epItem(6, 0, 4)] }
const stream = (Index: number, Type: string, extra: any = {}) => ({ Index, Type, Codec: 'x', IsDefault: false, IsForced: false, IsExternal: false, ...extra })
const STREAMS = [
  stream(0, 'Video', { Codec: 'h264' }), stream(1, 'Audio', { Codec: 'aac', Language: 'jpn', DisplayTitle: 'Japanese - AAC - Stereo', IsDefault: true }), stream(2, 'Audio', { Codec: 'aac', Language: 'eng', DisplayTitle: 'English - AAC - Stereo' }),
  stream(3, 'Subtitle', { Codec: 'ass', Language: 'eng', DisplayTitle: 'English - ASS', IsTextSubtitleStream: true, IsDefault: true }), stream(4, 'Subtitle', { Codec: 'subrip', Language: 'ger', IsTextSubtitleStream: true }),
  stream(5, 'Subtitle', { Codec: 'pgssub', DisplayTitle: 'English - PGS', IsTextSubtitleStream: false }), stream(6, 'Subtitle', { Codec: 'dvdsub' }),
  stream('7', 'Subtitle', { IsTextSubtitleStream: true }), stream(-1, 'Audio'), stream(8, 'EmbeddedImage'), null,
]
const source = (Id: string, extra: any = {}) => ({ Id, Protocol: 'File', Container: 'mkv', RunTimeTicks: 8340 * TICKS, ETag: 'abc123', SupportsDirectPlay: true, SupportsDirectStream: true, SupportsTranscoding: true, MediaStreams: STREAMS, DefaultAudioStreamIndex: 1, ...extra })
// As StreamInfo.ToUrl builds it: the token of the request is in the address.
const transcodingUrl = (Id: string, start = 0) => `/videos/${Id}/stream.mp4?DeviceId=${DEVICE}&MediaSourceId=${Id}&VideoCodec=h264&AudioCodec=aac&AudioStreamIndex=1&VideoBitrate=139616000&PlaySessionId=sess1&api_key=${KEY}${start ? `&StartTimeTicks=${start}` : ''}&TranscodeReasons=VideoCodecNotSupported`
const transcoded = (Id: string, start = 0) => source(Id, { SupportsDirectPlay: false, SupportsDirectStream: false, TranscodingUrl: transcodingUrl(Id, start), TranscodingSubProtocol: 'http', TranscodingContainer: 'mp4' })

type Route = unknown | ((req: { url: URL; body: any }) => unknown)
function stubFetch(routes: Record<string, Route>) {
  const calls: { url: string; key: string; path: string; method: string; headers: Record<string, string>; body: any; query: URLSearchParams }[] = []
  const fetch = async (url: string, init: any) => {
    const u = new URL(url), key = `${init.method ?? 'GET'} ${u.pathname}`, body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ url, key, path: u.pathname, method: init.method ?? 'GET', headers: init.headers ?? {}, body, query: u.searchParams })
    let r = routes[key]
    if (typeof r === 'function') r = (r as any)({ url: u, body })
    if (r === 'throw') throw new TypeError('fetch failed')
    if (r instanceof Response) return r
    if (r === 204) return new Response(null, { status: 204 })
    if (r === undefined || typeof r === 'number') return new Response(JSON.stringify({ message: 'NotFound' }), { status: (r as number) ?? 404 })
    if (typeof r === 'string') return new Response(r, { status: 200, headers: { 'content-type': 'text/vtt' } })
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, calls }
}

// ---------------------------------------------------------------- pure parts

async function pure() {
  console.log('\n[Matching by provider id]')
  await test('movies by TMDB id, series by TVDB and TMDB id; the provider name in any case; the first of two duplicates', () => {
    const lib = mapLibrary(ITEMS)
    assert.equal(lib.movies.get(550)!.id, MOVIE) // not the 4K duplicate listed after it
    assert.equal(lib.movies.get(550)!.position, 1200)
    assert.deepEqual([lib.movies.get(550)!.alt!.map(a => a.id), lib.movies.get(693134)!.alt], [[MOVIE_DUP], undefined]) // the other copy is kept as an alternative
    assert.equal(lib.movies.get(693134)!.id, HEVC)
    assert.deepEqual([lib.tvdb.get(371980)!.id, lib.tmdb.get(95396)!.id, lib.tvdb.get(377543)!.id, lib.tmdb.has(377543)], [SHOW, SHOW, ANIME, false])
  })
  await test('hostile and malformed items are left out: bad ids, ids that are not plain numbers, other item types, no name', () => {
    const lib = mapLibrary(ITEMS)
    assert.deepEqual([...lib.movies.keys()].sort((a, b) => a - b), [550, 7777, 9001, 693134])
    assert.deepEqual([lib.tvdb.size, lib.tmdb.size], [2, 1])
    for (const bad of [null, undefined, 7, 'x', [], { Items: 'x' }, { Items: { length: 3 } }]) assert.equal(mapLibrary(bad).movies.size, 0)
    assert.deepEqual([guid('../../Users'), guid(id('a') + '/x'), guid(7), guid(id('A')), guid('3F2B8C1E-5A4D-4E6F-9A7B-0C1D2E3F4A5B')], [null, null, null, id('a'), DEVICE])
  })
  await test('episodes: by season and episode number; a file that holds two episodes answers for both; missing (virtual) ones are not files', () => {
    const eps = mapJfEpisodes(SHOW_EPS)
    assert.equal(eps.length, 3)
    assert.deepEqual([findEpisode(eps, 1, 1)?.name, findEpisode(eps, 1, 2)?.name, findEpisode(eps, 1, 3)?.name, findEpisode(eps, 2, 1)?.name], ['E1', 'E2', 'E2', 'E1'])
    assert.deepEqual([findEpisode(eps, 1, 4), findEpisode(eps, 1, 9), findEpisode(eps, 3, 1), findEpisode(mapJfEpisodes(null), 1, 1)], [null, null, null, null])
  })
  await test('users: id and name, disabled ones and junk left out', () => {
    assert.deepEqual(mapUsers([{ Id: USER, Name: 'kavish', Policy: { IsDisabled: false } }, { Id: USER2, Name: 'guest', Policy: { IsDisabled: true } }, { Id: 'x', Name: 'bad' }, { Id: id('3') }, null]), [{ id: USER, name: 'kavish' }])
    assert.deepEqual(mapUsers({ Id: USER }), [])
  })

  console.log('\n[Stream choice]')
  await test('a file the player can take is played as it is: a static stream address without any key', () => {
    const s = chooseStream(BASE, MOVIE, source(MOVIE), DEVICE)!
    assert.equal(s.mode, 'direct')
    assert.equal(s.url, `${BASE}/Videos/${MOVIE}/stream.mkv?static=true&mediaSourceId=${MOVIE}&deviceId=${DEVICE}&Tag=abc123`)
    assert.equal(chooseStream(BASE, MOVIE, source(MOVIE, { Container: 'mov,mp4,m4a,3gp' }), DEVICE)!.url.split('?')[0], `${BASE}/Videos/${MOVIE}/stream.mov`)
    assert.equal(chooseStream(BASE, MOVIE, source(MOVIE, { Container: '../x', ETag: '"><' }), DEVICE)!.url, `${BASE}/Videos/${MOVIE}/stream?static=true&mediaSourceId=${MOVIE}&deviceId=${DEVICE}`)
    assert.equal(chooseStream(`${BASE}/jellyfin`, MOVIE, source(MOVIE), DEVICE)!.url.split('?')[0], `${BASE}/jellyfin/Videos/${MOVIE}/stream.mkv`)
  })
  await test('otherwise the server converts it into one http stream: its address is used with the key taken out', () => {
    const s = chooseStream(BASE, HEVC, transcoded(HEVC, 600 * TICKS), DEVICE)!
    assert.equal(s.mode, 'transcode')
    const u = new URL(s.url)
    assert.deepEqual([u.origin, u.pathname, u.searchParams.get('PlaySessionId'), u.searchParams.get('StartTimeTicks'), u.searchParams.has('api_key')], [BASE, `/videos/${HEVC}/stream.mp4`, 'sess1', String(600 * TICKS), false])
    assert.ok(!s.url.includes(KEY))
    for (const name of ['ApiKey', 'API_KEY', 'apikey', 'Token', 'X-Emby-Token']) assert.ok(!chooseStream(BASE, HEVC, transcoded(HEVC, 0), DEVICE)!.url.includes('secret') && !chooseStream(BASE, HEVC, { ...transcoded(HEVC), TranscodingUrl: `/videos/${HEVC}/stream.mp4?${name}=secret&x=1` }, DEVICE)!.url.includes('secret'), name)
  })
  await test('what a plain <video> cannot take is refused: HLS playlists, addresses that are not a video stream of this server', () => {
    const none = (extra: any) => chooseStream(BASE, HEVC, { ...transcoded(HEVC), ...extra }, DEVICE)
    assert.equal(none({ TranscodingUrl: `/videos/${HEVC}/master.m3u8?api_key=${KEY}`, TranscodingSubProtocol: 'hls' }), null)
    assert.equal(none({ TranscodingSubProtocol: 'hls' }), null)
    for (const TranscodingUrl of [`/videos/${HEVC}/master.m3u8`, '/Users', `/videos/${HEVC}/stream.mp4/../../Users`, `//evil.example/videos/${HEVC}/stream.mp4`, `http://evil.example/videos/${HEVC}/stream.mp4`, `@evil.example/videos/${HEVC}/stream.mp4`, '', 7, null, `/videos/${HEVC}/stream.mp4?x=${'a'.repeat(5000)}`])
      assert.equal(none({ TranscodingUrl }), null, String(TranscodingUrl).slice(0, 60))
    assert.equal(none({ SupportsTranscoding: false }), null)
    assert.equal(chooseStream(BASE, HEVC, source(HEVC, { SupportsDirectPlay: false }), DEVICE), null) // nothing offered
    assert.equal(chooseStream(BASE, '../x', source(MOVIE), DEVICE), null)
    assert.equal(chooseStream(BASE, MOVIE, source('a/b'), DEVICE), null)
    assert.equal(chooseStream(BASE, MOVIE, null, DEVICE), null)
  })
  await test('the device profile asks for one progressive mp4 stream (no HLS) and keeps 10-bit h264 out of direct play', () => {
    assert.deepEqual(DEVICE_PROFILE.TranscodingProfiles.map(p => [p.Container, p.Protocol, p.VideoCodec, p.AudioCodec, p.Context]), [['mp4', 'http', 'h264', 'aac', 'Streaming']])
    assert.ok(DEVICE_PROFILE.CodecProfiles[0].Conditions.some(c => c.Property === 'VideoBitDepth' && c.Value === '8'))
    assert.ok(!JSON.stringify(DEVICE_PROFILE).includes('hevc'))
  })
  await test('the profile for what this PC plays: HEVC in direct play AND in the conversion\'s copy list only when it plays here; 10-bit only when that does', () => {
    const of = (caps: any) => { const p = deviceProfile(checkCaps(caps)); return [p.DirectPlayProfiles[0].VideoCodec, p.TranscodingProfiles[0].VideoCodec, p.CodecProfiles.find(c => c.Codec === 'hevc')?.Conditions.find(c => c.Property === 'VideoBitDepth')!.Value ?? null] }
    assert.deepEqual(of({ hevc: false, hevc10: false, uhd: false }), ['h264,vp9,av1', 'h264', null])
    assert.deepEqual(of({ hevc: true, hevc10: false, uhd: false }), ['h264,hevc,vp9,av1', 'h264,hevc', '8'])
    assert.deepEqual(of({ hevc: true, hevc10: true, uhd: false }), ['h264,hevc,vp9,av1', 'h264,hevc', '10'])
    assert.deepEqual(of({ hevc: false, hevc10: true }), ['h264,vp9,av1', 'h264', null]) // 10-bit without HEVC is nothing
    assert.deepEqual(deviceProfile(checkCaps(null)), DEVICE_PROFILE)
    // h264 is first in every list: it is what a real conversion produces. webm never carries HEVC. Still one progressive mp4.
    for (const caps of [{ hevc: true, hevc10: true, uhd: false }, { hevc: true, hevc10: false, uhd: false }]) {
      const p = deviceProfile(caps)
      assert.deepEqual([p.TranscodingProfiles.length, p.TranscodingProfiles[0].VideoCodec.split(',')[0], p.TranscodingProfiles[0].Container, p.TranscodingProfiles[0].Protocol, p.DirectPlayProfiles[1].VideoCodec, p.CodecProfiles[0]], [1, 'h264', 'mp4', 'http', 'vp8,vp9,av1', DEVICE_PROFILE.CodecProfiles[0]])
    }
  })
  await test('capabilities from the renderer are checked: only an exact `true` counts', () => {
    for (const bad of [null, undefined, 'x', 1, [], {}, { hevc: 'true', hevc10: 'true' }, { hevc: 1, hevc10: 1 }, { hevc: { a: 1 } }, { hevc10: true }]) assert.deepEqual(checkCaps(bad), { hevc: false, hevc10: false, uhd: false }, JSON.stringify(bad))
    assert.deepEqual([checkCaps({ hevc: true }), checkCaps({ hevc: true, hevc10: true, extra: 'x' })], [{ hevc: true, hevc10: false, uhd: false }, { hevc: true, hevc10: true, uhd: false }])
    assert.deepEqual([checkCaps({ hevc: true, uhd: true }).uhd, checkCaps({ uhd: true }).uhd, checkCaps({ hevc: true, uhd: 'yes' }).uhd], [true, false, false])
  })
  await test('HEVC is claimed exactly as far as it was probed: profile Main (Main 10 only with 10-bit), that bit depth, 1080p — 2160p only when that was probed', () => {
    const cond = (caps: any) => Object.fromEntries(deviceProfile(checkCaps(caps)).CodecProfiles.find(c => c.Codec === 'hevc')!.Conditions.map(c => [c.Property, `${c.Condition} ${c.Value}`]))
    assert.deepEqual(cond({ hevc: true }), { VideoProfile: 'EqualsAny main', VideoBitDepth: 'LessThanEqual 8', Width: 'LessThanEqual 1920', Height: 'LessThanEqual 1080' })
    assert.deepEqual(cond({ hevc: true, hevc10: true }), { VideoProfile: 'EqualsAny main|main 10', VideoBitDepth: 'LessThanEqual 10', Width: 'LessThanEqual 1920', Height: 'LessThanEqual 1080' })
    assert.deepEqual(cond({ hevc: true, hevc10: true, uhd: true }), { VideoProfile: 'EqualsAny main|main 10', VideoBitDepth: 'LessThanEqual 10', Width: 'LessThanEqual 3840', Height: 'LessThanEqual 2160' })
    // Without reasons from the server, a 4K HEVC file on a PC probed to 1080p counts as converted.
    const src = { MediaStreams: [{ Type: 'Video', Codec: 'hevc', BitDepth: 8, Width: 3840, Height: 2160 }, { Type: 'Audio', Codec: 'aac' }] }
    assert.deepEqual([conversion(src, `${BASE}/videos/${HEVC}/stream.mp4`, checkCaps({ hevc: true })).video, conversion(src, `${BASE}/videos/${HEVC}/stream.mp4`, checkCaps({ hevc: true, uhd: true })).video], [true, false])
  })
  await test('a stream that fails in the player is asked for again, converted, once — when it still carried the file\'s own picture (as it is, or copied)', () => {
    assert.equal(retryConverted({ mode: 'direct' }, false), true)
    assert.equal(retryConverted({ mode: 'transcode', converting: { video: false } }, false), true) // HEVC copied next to converted AC3: the picture may be what failed
    assert.equal(retryConverted({ mode: 'transcode', converting: { video: true } }, false), false) // already converted: nothing more to ask for
    assert.equal(retryConverted({ mode: 'transcode' }, false), false)
    for (const s of [{ mode: 'direct' as const }, { mode: 'transcode' as const, converting: { video: false } }]) assert.equal(retryConverted(s, true), false) // tried once already
  })
  await test('why a stream is converted: the picture (heavy) or only the sound / packaging — from Jellyfin\'s reasons, else from the file\'s codec', () => {
    const src = (video: any, audio: any) => ({ MediaStreams: [{ Type: 'Video', ...video }, { Type: 'Audio', IsDefault: true, ...audio }] })
    const url = (reasons?: string) => `${BASE}/videos/${HEVC}/stream.mp4?VideoCodec=h264${reasons ? `&TranscodeReasons=${reasons}` : ''}`
    const none = { hevc: false, hevc10: false, uhd: false }, main = { hevc: true, hevc10: false, uhd: false }, all = { hevc: true, hevc10: true, uhd: false }
    assert.deepEqual(conversion(src({ Codec: 'hevc', BitDepth: 10 }, { Codec: 'aac' }), url('VideoCodecNotSupported'), none), { video: true, why: 'HEVC (H.265) 10-bit video' })
    assert.deepEqual(conversion(src({ Codec: 'hevc', BitDepth: 8 }, { Codec: 'eac3' }), url('VideoCodecNotSupported,AudioCodecNotSupported'), none), { video: true, why: 'HEVC (H.265) video' })
    assert.deepEqual(conversion(src({ Codec: 'hevc', BitDepth: 10 }, { Codec: 'aac' }), url('VideoBitDepthNotSupported'), main), { video: true, why: 'HEVC (H.265) 10-bit video' })
    // Audio the browser cannot play, with video it can: the picture is copied.
    assert.deepEqual(conversion(src({ Codec: 'h264', BitDepth: 8 }, { Codec: 'ac3' }), url('AudioCodecNotSupported'), none), { video: false, why: 'AC3 audio' })
    assert.deepEqual(conversion(src({ Codec: 'hevc', BitDepth: 10 }, { Codec: 'truehd' }), url('AudioCodecNotSupported'), all), { video: false, why: 'TrueHD audio' })
    assert.deepEqual(conversion(src({ Codec: 'h264' }, { Codec: 'aac' }), url('ContainerNotSupported'), none), { video: false, why: 'the file format' })
    // No reasons in the address: judged from the codec and what this PC plays.
    assert.deepEqual([conversion(src({ Codec: 'hevc', BitDepth: 8 }, { Codec: 'dts' }), url(), none).video, conversion(src({ Codec: 'hevc', BitDepth: 8 }, { Codec: 'dts' }), url(), main), conversion(src({ Codec: 'hevc', BitDepth: 10 }, { Codec: 'dts' }), url(), main).video, conversion(src({ Codec: 'h264', BitDepth: 10 }, {}), url(), all).video, conversion(src({ Codec: 'mpeg2video' }, {}), url(), all).why],
      [true, { video: false, why: 'DTS audio' }, true, true, 'MPEG-2 video'])
    // Hostile values never reach the page as they are.
    assert.deepEqual([conversion(null, 'x', none), conversion({ MediaStreams: [{ Type: 'Video', Codec: '<img src=x>' }] }, 'not a url', none)], [{ video: false, why: 'audio' }, { video: true, why: 'video' }])
  })

  console.log('\n[Where the key may go]')
  const V = `/Videos/${MOVIE}/stream.mkv?static=true`
  await test('the header is added for a video stream on exactly the saved address, and nowhere else', () => {
    const auth = jellyfinAuth(KEY, DEVICE)
    const at = (url: string, method = 'GET', cfg = CFG) => streamAuth(url, method, cfg, DEVICE)
    assert.equal(at(BASE + V), auth)
    assert.equal(at(`${BASE}/videos/${HEVC}/stream.mp4?PlaySessionId=1`), auth)
    assert.equal(at(`${BASE}/Videos/${MOVIE}/stream`, 'HEAD'), auth)
    for (const url of [
      `http://192.168.1.50.evil.example:8096${V}`, `http://192.168.1.50:8096.evil.example${V}`, `http://192.168.1.5:8096${V}`, `http://192.168.1.50:8097${V}`, `http://192.168.1.50${V}`, `https://192.168.1.50:8096${V}`,
      `http://192.168.1.50:8096@evil.example${V}`, `http://user:pass@192.168.1.50:8096${V}`, `http://user@192.168.1.50:8096${V}`, `http://evil.example/?x=${BASE}${V}`, `http://evil.example/${BASE}${V}`,
      `${BASE}/Users`, `${BASE}/Items?x=/Videos/${MOVIE}/stream`, `${BASE}/Videos/${MOVIE}/stream/../../../Users`, `${BASE}/Videos/${MOVIE}/Subtitles/3/Stream.vtt`, `${BASE}/x/Videos/${MOVIE}/stream`, `${BASE}/Videos/nope/stream`,
      'file:///C:/x', 'not a url', '',
    ]) assert.equal(at(url), null, url)
    for (const method of ['POST', 'DELETE', 'PUT', 'OPTIONS']) assert.equal(at(BASE + V, method), null, method)
  })
  await test('no saved Jellyfin, a broken saved address or key: no header; a URL base is part of the match', () => {
    assert.equal(streamAuth(BASE + V, 'GET', {}), null)
    assert.equal(streamAuth(BASE + V, 'GET', { sonarr: { url: BASE, key: KEY } }), null)
    assert.equal(streamAuth(BASE + V, 'GET', { jellyfin: { url: BASE, key: 'x y' } }), null)
    assert.equal(streamAuth(`https://jf.example.com${V}`, 'GET', { jellyfin: { url: 'https://jf.example.com', key: KEY } }), null) // outside the home network without the switch
    const based: ServerConfig = { jellyfin: { url: 'http://nas.local/jellyfin', key: KEY } }
    assert.ok(streamAuth(`http://nas.local/jellyfin${V}`, 'GET', based, DEVICE)?.includes(`Token="${KEY}"`))
    assert.equal(streamAuth(`http://nas.local${V}`, 'GET', based, DEVICE), null)
    assert.equal(streamAuth(`http://nas.local/jellyfinx${V}`, 'GET', based, DEVICE), null)
  })
  await test('the whole rule of the request hook: only a media request of the app window; a header that does not belong is taken off', () => {
    const auth = jellyfinAuth(KEY, DEVICE)
    let read = 0
    const cfg = (c: ServerConfig = CFG) => () => { read++; return c }
    const req = (over: any = {}) => ({ url: BASE + V, method: 'GET', resourceType: 'media', webContentsId: 7, requestHeaders: { Range: 'bytes=0-', 'User-Agent': 'x' }, ...over })
    const run = (over: any = {}, win: number | null | undefined = 7, c?: ServerConfig) => streamHeaders(req(over), win, cfg(c), DEVICE)
    assert.deepEqual(run(), { Range: 'bytes=0-', 'User-Agent': 'x', Authorization: auth })
    assert.deepEqual(run({ method: 'HEAD' })!.Authorization, auth)
    // Not the app window's own media request: untouched, and the saved settings are not even read.
    read = 0
    for (const over of [{ webContentsId: 8 }, { webContentsId: undefined }, { resourceType: 'xhr' }, { resourceType: 'subFrame' }, { resourceType: 'mainFrame' }, { resourceType: 'image' }, { resourceType: 'other' }, { resourceType: 'webSocket' }])
      assert.equal(run(over), null, JSON.stringify(over))
    for (const win of [null, undefined]) for (const webContentsId of [7, undefined]) assert.equal(streamHeaders(req({ webContentsId }), win, cfg(), DEVICE), null) // the window is gone / not made yet
    assert.equal(read, 0)
    // Nothing saved for Jellyfin: answered at once, also when the request carries a header of its own.
    assert.equal(run({ requestHeaders: { Authorization: 'x' } }, 7, {}), null)
    assert.equal(run({ requestHeaders: { Authorization: 'x' } }, 7, { sonarr: { url: BASE, key: KEY } }), null)
    // A media request of the window that is not a stream of the saved server: nothing added, and an Authorization
    // header it carries (in any case) is removed — e.g. after a redirect away from the server.
    for (const over of [{ method: 'POST' }, { method: 'DELETE' }, { url: `http://192.168.1.50.evil.example:8096${V}` }, { url: `http://192.168.1.50:8096@evil.example${V}` }, { url: `http://192.168.1.5:8096${V}` }, { url: `https://192.168.1.50:8096${V}` }, { url: `${BASE}/Users` }, { url: `http://evil.example/?x=${BASE}${V}` }, { url: 'not a url' }]) {
      assert.equal(run(over), null, JSON.stringify(over)) // nothing to take off: left as it is
      for (const name of ['Authorization', 'authorization', 'AUTHORIZATION'])
        assert.deepEqual(run({ ...over, requestHeaders: { Range: 'bytes=0-', [name]: auth } }), { Range: 'bytes=0-' }, `${JSON.stringify(over)} ${name}`)
    }
    // A matching request that already has one (any case): replaced by exactly one.
    assert.deepEqual(run({ requestHeaders: { authorization: 'Bearer other', Range: 'bytes=0-' } }), { Range: 'bytes=0-', Authorization: auth })
  })
  await test('the header carries what Jellyfin\'s session calls need: Client, Device, DeviceId, Version, Token', () => {
    const fields = Object.fromEntries([...jellyfinAuth(KEY, DEVICE).replace(/^MediaBrowser /, '').matchAll(/(\w+)="([^"]*)"/g)].map(m => [m[1], m[2]]))
    assert.deepEqual(fields, { Client: 'Home Media', Device: 'Home Media', DeviceId: DEVICE, Version: '1', Token: KEY })
  })

  console.log('\n[Audio language and subtitles chosen on open]')
  const tr = (index: number, lang: string | null, o: Partial<MediaTrack> = {}): MediaTrack => ({ index, label: `t${index}`, default: false, lang, forced: false, sdh: false, ...o })
  const P = (audio: TrackPrefs['audio'], subs: TrackPrefs['subs']): TrackPrefs => ({ audio, subs })
  await test('language tags: ISO 639-2 / 639-1 / names / regions read alike; missing and "und" are unknown', () => {
    assert.deepEqual(['tam', 'ta', 'Tamil', 'eng', 'en-US', 'ENG', 'jpn', 'xyz'].map(langCode), ['ta', 'ta', 'ta', 'en', 'en', 'en', 'ja', 'xyz'])
    for (const v of [null, undefined, '', 'und', 'mul', 7]) assert.equal(langCode(v), null)
  })
  await test('audio: a Tamil movie whose file starts in Hindi switches to the Tamil track; already right or not there → kept', () => {
    const audio = [tr(1, 'hin', { default: true }), tr(2, 'tam'), tr(3, 'eng')]
    assert.equal(chooseTracks({ audio, subtitles: [], current: 1 }, 'ta', DEFAULT_TRACK_PREFS).audio, 2)
    assert.equal(chooseTracks({ audio, subtitles: [], current: 2 }, 'ta', DEFAULT_TRACK_PREFS).audio, null)
    assert.equal(chooseTracks({ audio, subtitles: [], current: 1 }, 'ko', DEFAULT_TRACK_PREFS).audio, null) // no Korean track
    assert.equal(chooseTracks({ audio, subtitles: [], current: 1 }, null, DEFAULT_TRACK_PREFS).audio, null)
    assert.equal(chooseTracks({ audio, subtitles: [], current: 1 }, 'ta', P('file', 'foreign')).audio, 2) // Tamil: Tamil audio even with "as the file says"
    assert.equal(chooseTracks({ audio, subtitles: [], current: 3 }, 'hi', P('file', 'foreign')).audio, null) // others: as the file says (Hindi would be 1)
  })
  const subs = [tr(10, 'eng', { forced: true }), tr(11, 'eng', { sdh: true }), tr(12, 'eng'), tr(13, 'tam'), tr(14, null, { default: true })]
  await test('subtitles "English when the audio isn\'t English": Tamil audio → full English (not forced, not SDH); English audio → forced only, or none', () => {
    assert.equal(chooseTracks({ audio: [tr(1, 'tam', { default: true })], subtitles: subs, current: 1 }, 'ta', DEFAULT_TRACK_PREFS).subtitle, 12)
    assert.equal(chooseTracks({ audio: [tr(1, 'eng', { default: true })], subtitles: subs, current: 1 }, 'en', DEFAULT_TRACK_PREFS).subtitle, 10)
    assert.equal(chooseTracks({ audio: [tr(1, 'eng', { default: true })], subtitles: [tr(12, 'eng')], current: 1 }, 'en', DEFAULT_TRACK_PREFS).subtitle, null)
    // Untagged audio counts as the title's language; nothing known at all → the file's default subtitles.
    assert.equal(chooseTracks({ audio: [tr(1, null, { default: true })], subtitles: subs, current: 1 }, 'ta', DEFAULT_TRACK_PREFS).subtitle, 12)
    assert.equal(chooseTracks({ audio: [tr(1, null, { default: true })], subtitles: subs, current: 1 }, null, DEFAULT_TRACK_PREFS).subtitle, 14)
    // Only SDH English: still English.
    assert.equal(chooseTracks({ audio: [tr(1, 'tam')], subtitles: [tr(11, 'en', { sdh: true }), tr(13, 'ta')], current: 1 }, 'ta', DEFAULT_TRACK_PREFS).subtitle, 11)
  })
  await test('subtitles off / always English / Tamil when available (else English for non-English audio)', () => {
    const t = { audio: [tr(1, 'eng', { default: true }), tr(2, 'tam')], subtitles: subs, current: 1 }
    assert.equal(chooseTracks(t, 'ta', P('original', 'off')).subtitle, null)
    assert.equal(chooseTracks(t, 'en', P('original', 'english')).subtitle, 12)
    assert.equal(chooseTracks(t, 'en', P('original', 'tamil')).subtitle, 13)
    assert.deepEqual(chooseTracks({ ...t, subtitles: [tr(12, 'eng')] }, 'ta', P('original', 'tamil')), { audio: 2, subtitle: 12 }) // Tamil audio, no Tamil subs → English
    assert.deepEqual(chooseTracks({ ...t, subtitles: [tr(12, 'eng')] }, 'en', P('original', 'tamil')), { audio: null, subtitle: null }) // English audio, no Tamil subs → none
  })
  await test('a choice made by hand wins for the rest of the title: audio language, subtitle language or off', () => {
    const t = { audio: [tr(1, 'tam', { default: true }), tr(2, 'eng')], subtitles: subs, current: 1 }
    assert.deepEqual(chooseTracks(t, 'ta', DEFAULT_TRACK_PREFS, { audio: 'en' }), { audio: 2, subtitle: 10 }) // English audio picked by hand: the normal rule, forced English only
    assert.equal(chooseTracks(t, 'ta', DEFAULT_TRACK_PREFS, { sub: 'off' }).subtitle, null)
    assert.equal(chooseTracks(t, 'ta', DEFAULT_TRACK_PREFS, { sub: 'ta' }).subtitle, 13)
  })
  await test('Tamil titles: Tamil audio whenever there is a Tamil track, English subtitles if any, else none — whatever the settings', () => {
    const audio = [tr(1, 'hin', { default: true }), tr(2, 'tam'), tr(3, 'eng')]
    for (const prefs of [DEFAULT_TRACK_PREFS, P('file', 'foreign'), P('file', 'tamil'), P('original', 'english')]) {
      assert.deepEqual(chooseTracks({ audio, subtitles: subs, current: 1 }, 'ta', prefs), { audio: 2, subtitle: 12 }, JSON.stringify(prefs)) // full English, not forced / SDH / Tamil
      assert.deepEqual(chooseTracks({ audio, subtitles: [tr(13, 'tam'), tr(15, 'hin')], current: 1 }, 'ta', prefs), { audio: 2, subtitle: null }) // no English: none, never Tamil / Hindi
    }
    // No Tamil track: the file's own audio, English subtitles if any.
    assert.deepEqual(chooseTracks({ audio: [tr(1, 'hin', { default: true }), tr(3, 'eng')], subtitles: subs, current: 1 }, 'ta', P('file', 'foreign')), { audio: null, subtitle: 12 })
    assert.deepEqual(chooseTracks({ audio: [tr(1, 'hin', { default: true })], subtitles: [], current: 1 }, 'ta', DEFAULT_TRACK_PREFS), { audio: null, subtitle: null })
    // Only forced English: still the English track (the only English there is).
    assert.equal(chooseTracks({ audio, subtitles: [tr(10, 'eng', { forced: true })], current: 1 }, 'ta', DEFAULT_TRACK_PREFS).subtitle, 10)
    // Subtitles switched off in Settings stay off.
    assert.equal(chooseTracks({ audio, subtitles: subs, current: 1 }, 'ta', P('original', 'off')).subtitle, null)
    // A pick by hand for the title still wins.
    assert.deepEqual(chooseTracks({ audio, subtitles: subs, current: 1 }, 'ta', DEFAULT_TRACK_PREFS, { audio: 'hi', sub: 'ta' }), { audio: null, subtitle: 13 })
    assert.equal(chooseTracks({ audio, subtitles: subs, current: 1 }, 'ta', DEFAULT_TRACK_PREFS, { sub: 'off' }).subtitle, null)
    // Audio picked by hand: subtitles follow the normal settings for that audio (English audio → forced English only).
    assert.deepEqual(chooseTracks({ audio, subtitles: subs, current: 1 }, 'ta', DEFAULT_TRACK_PREFS, { audio: 'en' }), { audio: 3, subtitle: 10 })
    assert.deepEqual(chooseTracks({ audio, subtitles: subs, current: 1 }, 'ta', P('original', 'english'), { audio: 'en' }), { audio: 3, subtitle: 12 })
  })
  await test('unknown / junk original language: treated as unknown, nothing switched, no error', () => {
    const t = { audio: [tr(1, 'hin', { default: true }), tr(2, 'tam')], subtitles: [tr(12, 'eng')], current: 1 }
    for (const l of ['', '??', null, undefined, 'x-y', 'und']) assert.equal(chooseTracks(t, l as any, DEFAULT_TRACK_PREFS).audio, null, String(l))
  })
  await test('untagged tracks picked by hand are kept by position for the title; a position that is not there → nothing forced', () => {
    const t = { audio: [tr(1, null, { default: true }), tr(2, null)], subtitles: [tr(5, null), tr(6, null)], current: 1 }
    assert.deepEqual(chooseTracks(t, 'ta', DEFAULT_TRACK_PREFS, { audio: '#2', sub: '#6' }), { audio: 2, subtitle: 6 })
    assert.deepEqual(chooseTracks(t, 'ta', DEFAULT_TRACK_PREFS, { audio: '#9', sub: '#9' }), { audio: null, subtitle: null })
  })
  await test('Cantonese (TMDB "cn") matches tracks tagged yue / Cantonese, or Chinese when that is all there is; Mandarin is "zh"', () => {
    assert.deepEqual(['yue', 'Cantonese', 'cmn', 'Mandarin', 'chi', 'zho'].map(langCode), ['cn', 'cn', 'zh', 'zh', 'zh', 'zh'])
    assert.equal(chooseTracks({ audio: [tr(1, 'eng', { default: true }), tr(2, 'yue')], subtitles: [], current: 1 }, 'cn', DEFAULT_TRACK_PREFS).audio, 2)
    assert.equal(chooseTracks({ audio: [tr(1, 'eng', { default: true }), tr(2, 'chi')], subtitles: [], current: 1 }, 'cn', DEFAULT_TRACK_PREFS).audio, 2)
    assert.equal(chooseTracks({ audio: [tr(1, 'eng', { default: true }), tr(2, 'yue')], subtitles: [], current: 1 }, 'zh', DEFAULT_TRACK_PREFS).audio, null) // Mandarin wanted: Cantonese is not it
  })
  await test('saved preferences: defaults "original language" and "English when the audio isn\'t English"; junk falls back', () => {
    assert.deepEqual(parseTrackPrefs(null), DEFAULT_TRACK_PREFS)
    assert.deepEqual(DEFAULT_TRACK_PREFS, { audio: 'original', subs: 'foreign' })
    assert.deepEqual(parseTrackPrefs('{"audio":"file","subs":"tamil"}'), { audio: 'file', subs: 'tamil' })
    assert.deepEqual(parseTrackPrefs('{"audio":"x","subs":"<b>"}'), DEFAULT_TRACK_PREFS)
    assert.deepEqual(parseTrackPrefs('not json'), DEFAULT_TRACK_PREFS)
  })

  console.log('\n[Tracks, resume, reports]')
  await test('subtitles: only text tracks can be picked; picture tracks are counted; audio tracks are listed', () => {
    const t = mapTracks(source(MOVIE))
    assert.deepEqual(t.subtitles, [{ index: 3, label: 'English - ASS', default: true, lang: 'eng', forced: false, sdh: false }, { index: 4, label: 'ger', default: false, lang: 'ger', forced: false, sdh: false }])
    const flags = mapTracks({ MediaStreams: [{ Type: 'Subtitle', Index: 1, IsTextSubtitleStream: true, IsForced: true }, { Type: 'Subtitle', Index: 2, IsTextSubtitleStream: true, Title: 'English SDH' }, { Type: 'Subtitle', Index: 3, IsTextSubtitleStream: true, IsHearingImpaired: true }] }).subtitles
    assert.deepEqual(flags.map(f => [f.lang, f.forced, f.sdh]), [[null, true, false], [null, false, true], [null, false, true]])
    assert.equal(t.imageSubs, 2)
    assert.deepEqual(t.audio.map(a => [a.index, a.label, a.default]), [[1, 'Japanese - AAC - Stereo', true], [2, 'English - AAC - Stereo', false]])
    assert.deepEqual(mapTracks(null), { subtitles: [], imageSubs: 0, audio: [] })
  })
  await test('resume: Senpai\'s own position first, else Jellyfin\'s; nothing in the first 30 s or the last minute', () => {
    assert.equal(resumeChoice({ t: 400, d: 1440 }, 900, 1440), 400)
    assert.equal(resumeChoice(null, 900.7, 1440), 900)
    assert.equal(resumeChoice(undefined, 0, 1440), 0)
    assert.equal(resumeChoice({ t: 10, d: 1440 }, 900, 1440), 900) // too early to be a real position
    assert.equal(resumeChoice({ t: 1400, d: 1440 }, 20, 1440), 0) // both useless
    assert.equal(resumeChoice(null, 1400, 1440), 0)
    // Jellyfin's position past the point where the episode counts as watched: from the beginning (it would be marked watched at once).
    assert.equal(MAIN_WATCHED_AT, WATCHED_AT)
    assert.deepEqual([resumeChoice(null, 1220, 1440), resumeChoice(null, 1230, 1440), resumeChoice(null, 1300, 1440), resumeChoice({ t: 10, d: 1440 }, 1300, 1440)], [1220, 0, 0, 0])
    assert.equal(resumeChoice(null, 1300, 0), 1300) // length not told: nothing to measure against
    assert.equal(resumeChoice({ t: 400, d: 1440 }, 0, 0), 400) // length not told by the server: Senpai's own
    for (const bad of [{ t: '400' }, { t: NaN }, { t: Infinity }, { t: -5 }, { t: 1e12 }, {}, 'x', 7]) assert.equal(resumeChoice(bad as any, 0, 1440), 0)
  })
  await test('a report from the renderer is checked; its body is what Jellyfin expects', () => {
    const r = checkReport({ itemId: MOVIE, sourceId: MOVIE, playSessionId: 'sess1', position: 61.5, paused: false, mode: 'transcode' })!
    assert.deepEqual(reportBody(r), { ItemId: MOVIE, MediaSourceId: MOVIE, PlaySessionId: 'sess1', PositionTicks: 615_000_000, IsPaused: false, CanSeek: true, PlayMethod: 'Transcode' })
    assert.deepEqual(reportBody(checkReport({ itemId: MOVIE, sourceId: MOVIE, playSessionId: null, position: 0, paused: true, mode: 'direct' })!), { ItemId: MOVIE, MediaSourceId: MOVIE, PositionTicks: 0, IsPaused: true, CanSeek: true, PlayMethod: 'DirectPlay' })
    for (const bad of [null, {}, { itemId: '../x', sourceId: MOVIE, position: 1 }, { itemId: MOVIE, sourceId: 'a/b', position: 1 }, { itemId: MOVIE, sourceId: MOVIE, position: -1 }, { itemId: MOVIE, sourceId: MOVIE, position: 'x' }, { itemId: MOVIE, sourceId: MOVIE, position: 1e9 }]) assert.equal(checkReport(bad), null)
    assert.equal(checkReport({ itemId: MOVIE, sourceId: MOVIE, position: 1, playSessionId: 'a b/../c' })!.playSessionId, null)
    assert.equal(webUrl(BASE, MOVIE), `${BASE}/web/#/details?id=${MOVIE}`)
  })
}

// ---------------------------------------------------------------- renderer rules

async function renderer() {
  console.log('\n[Where Watch leads]')
  const row = (media_type: any, n = 5) => ({ id: n, title: 'T', title_en: null, mal_id: null, episodes_total: 12, media_type })
  await test('every type × on the server or not: a file on the server → the home-server player; a movie / TV show never gets the streaming route', () => {
    assert.equal(watchPath(row('movie'), 1, true), '/play/5/1')
    assert.equal(watchPath(row('tv'), 7, true), '/play/5/7')
    assert.equal(watchPath(row('anime'), 3, true), '/play/5/3')
    assert.equal(watchPath(row(undefined), 3, true), '/play/5/3')
    assert.equal(watchPath(row('movie'), 1, false), '/anime/5')
    assert.equal(watchPath(row('tv'), 7, false), '/anime/5')
    assert.ok(watchPath(row('anime'), 3, false).startsWith('/watch/5/3?'))
    assert.ok(watchPath(row(undefined), 3, false).startsWith('/watch/5/3?'))
    for (const type of ['movie', 'tv']) for (const local of [true, false, undefined]) assert.ok(!watchPath(row(type), 2, local).startsWith('/watch'), `${type} ${local}`)
  })
  const calls: string[] = []
  const api = (jellyfin: boolean, found: Record<number, true> | 'throw') => {
    (globalThis as any).window = { api: {
      server: { config: async () => ({ sonarr: null, radarr: null, jellyfin: jellyfin ? { url: BASE, hasKey: true, outside: false } : null }), onChanged: () => () => {} },
      play: { available: async (ids: number[]) => { calls.push(`available ${ids.join()}`); if (found === 'throw') throw new Error('x'); return found } },
    } }
    serverConfigChanged()
  }
  await test('Jellyfin not set up: nothing is asked and every route is as before', async () => {
    api(false, { 5: true })
    await checkLocal([5, 6])
    assert.deepEqual(calls, [])
    assert.deepEqual([hasLocal(5), watchPath(row('movie'), 1), watchPath(row('anime'), 1).split('?')[0]], [false, '/anime/5', '/watch/5/1'])
  })
  await test('Jellyfin set up: one batch request, remembered; unknown (no answer) behaves as without a server', async () => {
    api(true, 'throw')
    await checkLocal([5, 6])
    assert.deepEqual([hasLocal(5), watchPath(row('tv'), 1)], [false, '/anime/5'])
    calls.length = 0
    api(true, { 5: true })
    await checkLocal([5, 6]); await checkLocal([5, 6])
    assert.deepEqual(calls, ['available 5,6'])
    assert.deepEqual([hasLocal(5), hasLocal(6)], [true, false])
    assert.deepEqual([watchPath(row('movie'), 1), watchPath(row('tv'), 4), watchPath(row('anime'), 2), watchPath(row('movie', 6), 1), watchPath(row('anime', 6), 2).split('?')[0]], ['/play/5/1', '/play/5/4', '/play/5/2', '/anime/6', '/watch/6/2'])
    assert.ok(watchPath(row('anime'), 2, false).startsWith('/watch/5/2?')) // "Play from sites instead"
    api(false, {}) // the server was removed in Settings
    assert.equal(hasLocal(5), false)
  })
  await test('the series is on the server but this file is not: an anime goes on to the streaming route, a movie / TV show back to its page; other problems stay on the player', () => {
    for (const reason of ['absent', 'unmatched']) {
      assert.ok(missingFileRoute(row('anime'), 3, reason)!.to.startsWith('/watch/5/3?'), reason)
      assert.ok(missingFileRoute(row(undefined), 3, reason)!.to.startsWith('/watch/5/3?'), reason)
      assert.equal(missingFileRoute(row('tv'), 3, reason)!.to, '/anime/5')
      assert.equal(missingFileRoute(row('movie'), 1, reason)!.to, '/anime/5')
    }
    for (const reason of ['unsupported', 'not-set', 'no-user', 'error', '', 'x']) for (const type of ['anime', 'tv', 'movie']) assert.equal(missingFileRoute(row(type), 1, reason), null, `${type} ${reason}`)
    // Only "absent" says it is not on the server; "unmatched" shows what the answer said (what to do about it).
    const said = "Home Media does not know which season this episode is in yet — open the show's page once, then try again"
    assert.deepEqual([missingFileRoute(row('tv'), 3, 'absent', said)!.message, missingFileRoute(row('movie'), 1, 'absent', said)!.message, missingFileRoute(row('anime'), 3, 'absent', said)!.message],
      ['This episode is not on your home server', 'This movie is not on your home server', 'This episode is not on your home server — playing from the sites'])
    assert.deepEqual([missingFileRoute(row('tv'), 3, 'unmatched', said)!.message, missingFileRoute(row('anime'), 3, 'unmatched', 'No episode mapping')!.message], [said, 'No episode mapping — playing from the sites'])
    assert.equal(missingFileRoute(row('tv'), 3, 'unmatched')!.message, 'This episode is not on your home server') // an answer without words
  })
  await test('Next: only an episode that is out, by the title page\'s rule; a count that is not known leaves only the total', () => {
    const tv = { media_type: 'tv', airing_status: 'RELEASING', episodes_total: 10 }
    assert.deepEqual([airedCount(tv, 6, 10), airedCount(tv, null, 10), airedCount({ ...tv, airing_status: 'FINISHED' }, 6, 0), airedCount({ ...tv, airing_status: 'NOT_YET_RELEASED' }, 6, 10)], [6, 0, 10, 0])
    const anime = { media_type: 'anime', airing_status: 'RELEASING', episodes_total: 12 }
    assert.deepEqual([airedCount(anime, 7, 8), airedCount(anime, null, 5), airedCount(anime, 7, Infinity), airedCount({ ...anime, episodes_total: null }, null, Infinity)], [7, 5, 7, 0])
    assert.deepEqual([nextIsOut(5, 6, 10), nextIsOut(6, 6, 10), nextIsOut(9, 10, 10), nextIsOut(10, 10, 10), nextIsOut(6, null, 10), nextIsOut(10, null, 10), nextIsOut(40, null, null), nextIsOut(3, 3, null)], [true, false, true, false, true, false, true, false])
    // "None are out" is not "not known": an upcoming title has no next episode, a count nobody could make leaves the total.
    const next = (a: any, ep: number, meta: number | null, schedule = Infinity) => nextIsOut(ep, airedKnown(a, meta, schedule), a.episodes_total)
    for (const type of ['tv', 'anime']) {
      const soon = { media_type: type, airing_status: 'NOT_YET_RELEASED', episodes_total: 10 }
      assert.deepEqual([airedKnown(soon, null, 0), next(soon, 1, null, 0), next(soon, 1, 6, 10)], [0, false, false], type)
      const running = { media_type: type, airing_status: 'RELEASING', episodes_total: 10 }
      assert.deepEqual([next(running, 2, 3, 3), next(running, 3, 3, 3), next(running, 1, 0, 0)], [true, false, false], type) // 3 of 10 out; dated, none out
      const done = { media_type: type, airing_status: 'FINISHED', episodes_total: 10 }
      assert.deepEqual([next(done, 9, null), next(done, 10, null), next(done, 3, 3)], [true, false, true], type)
    }
    // Not known: a running TV show without dated episodes, a finished title without a total.
    assert.deepEqual([airedKnown(tv, null, 0), next(tv, 4, null, 0), next(tv, 10, null, 0), airedKnown({ media_type: 'tv', airing_status: 'FINISHED', episodes_total: null }, null, Infinity), next({ media_type: 'anime', airing_status: 'FINISHED', episodes_total: null }, 40, null)], [null, true, false, null, true])
    assert.deepEqual([airedKnown(anime, null, 0), next(anime, 1, null, 0)], [0, false]) // a running anime whose schedule says episode 1 is still to come
  })

  console.log('\n[Started]')
  await test('really playing: a title not started or shelved becomes Watching through the shared helper; one already going is left alone', async () => {
    assert.deepEqual([STARTED_AFTER, RESUME_DONE_AT, resumeDone(1320, 1440), resumeDone(1330, 1440), resumeDone(5, 0)], [20, 0.92, false, true, false])
    const writes: any[] = []
    let entry: any = null
    ;(globalThis as any).window = { api: { db: { getLibraryEntry: async () => entry, upsertLibraryEntry: async (e: any) => { writes.push(e) } } } }
    const now = new Date(2026, 11, 7, 20, 0)
    assert.equal(await recordStarted(7, now), true)
    assert.deepEqual(writes[0], { anime_id: 7, my_status: 'watching', last_watched_at: now.toISOString(), source: 'in-app', progress: 0, started_at: '2026-12-07' })
    for (const my_status of ['plan_to_watch', 'on_hold', 'dropped']) { entry = { my_status, progress: 3, started_at: '2026-01-01' }; assert.equal(await recordStarted(7, now), true, my_status) }
    assert.deepEqual(writes.at(-1), { anime_id: 7, my_status: 'watching', last_watched_at: now.toISOString() }) // progress and the start date are kept
    const before = writes.length
    for (const my_status of ['watching', 'completed']) { entry = { my_status, progress: 3 }; assert.equal(await recordStarted(7, now), false, my_status) }
    assert.equal(writes.length, before)
  })

  console.log('\n[Watched]')
  await test('the threshold is the streaming player\'s (85 %), and a watched episode goes through the shared progress path', async () => {
    assert.equal(WATCHED_AT, 0.85)
    assert.deepEqual([isWatched(1223, 1440), isWatched(1225, 1440), isWatched(100, 0), isWatched(1440, 1440)], [false, true, false, true])
    const written: any[] = []
    let entry: any = { my_status: 'plan_to_watch', progress: 0, started_at: null, finished_at: null }
    ;(globalThis as any).window = { api: { db: {
      addWatchEvent: async (e: any) => { written.push(['event', e.anime_id, e.episode, e.source]) }, getLibraryEntry: async () => entry,
      upsertLibraryEntry: async (e: any) => { written.push(['entry', e.my_status ?? null, e.progress]); entry = { ...entry, ...e } },
    } } }
    const tv = { media_type: 'tv', airing_status: 'RELEASING', episodes_total: 9 }
    const first = await recordWatched(7, 1, 'in-app · home server', completionTotal(tv))
    assert.deepEqual([first!.my_status, first!.progress], ['watching', 1])
    // The latest episode of a show that is still running does not complete it (completionTotal), a finished one does.
    assert.equal((await recordWatched(7, 9, 'in-app · home server', completionTotal(tv)))!.my_status, undefined)
    assert.equal((await recordWatched(7, 9, 'in-app · home server', completionTotal({ ...tv, airing_status: 'FINISHED' })))!.my_status, 'completed')
    entry = null // a movie that is not in the library yet
    assert.equal((await recordWatched(8, 1, 'in-app · home server', completionTotal({ media_type: 'movie', airing_status: 'FINISHED', episodes_total: 1 })))!.my_status, 'completed')
    assert.deepEqual(written.filter(w => w[0] === 'event').map(w => w.slice(1)), [[7, 1, 'in-app · home server'], [7, 9, 'in-app · home server'], [7, 9, 'in-app · home server'], [8, 1, 'in-app · home server']])
  })
}

// ---------------------------------------------------------------- handlers, end to end

async function handlers() {
  const wasm = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-play-test-'))
  const db: Record<string, (...a: any[]) => any> = {}
  const call = (name: string, ...args: any[]) => db[name](null, ...args)

  console.log('\n[Device id]')
  await test('made once per install, the same on every call and after a restart, different in another profile, not in backups', async () => {
    await initDatabase(wasm, path.join(dir, 'other.db'))
    const other = deviceId()
    await initDatabase(wasm, path.join(dir, 'senpai.db'))
    registerAllHandlers({ handle: (name: string, fn: any) => { db[name] = fn } } as any)
    const mine = deviceId()
    assert.match(mine, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
    assert.equal(deviceId(), mine)
    assert.notEqual(mine, other)
    assert.ok(jellyfinAuth(KEY).includes(`DeviceId="${mine}"`))
    await initDatabase(wasm, path.join(dir, 'senpai.db'))
    assert.equal(deviceId(), mine)
    assert.ok(!call('db:exportData').includes(mine))
    call('db:importData', JSON.stringify({ app_state: [{ key: 'device_id', value: other }] })) // a backup made by hand on another PC
    assert.equal(deviceId(), mine)
    // The renderer cannot read or replace it through the general settings channel.
    assert.deepEqual([call('db:getAppState', 'device_id'), call('db:setAppState', 'device_id', other), deviceId()], [null, false, mine])
    setAppState('device_id', 'x", Token="evil') // whatever is stored, only a UUID reaches the header
    const fresh = deviceId()
    assert.match(fresh, /^[0-9a-f-]{36}$/)
    assert.equal(deviceId(), fresh)
  })

  const movie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 550, title: 'Fight Club', episodes_total: 1, airing_status: 'FINISHED' })
  const hevc = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 693134, title: 'Dune: Part Two', episodes_total: 1 })
  const hls = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 9001, title: 'Only HLS', episodes_total: 1 })
  const gone = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 4242, title: 'Not on the server', episodes_total: 1 })
  const tv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 95396, title: 'Severance', episodes_total: 12 })
  const anime = call('db:upsertAnime', { anilist_id: 145064, title: 'Jujutsu Kaisen 2nd Season', episodes_total: 23, format: 'TV' })
  const unmapped = call('db:upsertAnime', { anilist_id: 999001, title: 'Obscure OVA', episodes_total: 2, format: 'OVA' })
  const animeMovie = call('db:upsertAnime', { anilist_id: 999002, title: 'Jujutsu Kaisen 0', episodes_total: 1, format: 'MOVIE' })
  // The show's seasons as the TMDB client saves them: season 1 has 9 episodes, season 2 three.
  setAppState('tmdb_tv_95396', JSON.stringify({ seasons: [{ season: 1, episodes: Array.from({ length: 9 }, (_, i) => ({ episode: i + 1 })) }, { season: 2, episodes: [1, 2, 3].map(episode => ({ episode })) }] }))

  const users = [{ Id: USER, Name: 'kavish', Policy: {} }, { Id: USER2, Name: 'guest', Policy: {} }]
  const routes: Record<string, Route> = {
    'GET /System/Info': { ProductName: 'Jellyfin Server', Version: '10.10.7' },
    'GET /Users': users,
    'GET /Items': ITEMS,
    [`GET /Shows/${SHOW}/Episodes`]: SHOW_EPS, [`GET /Shows/${ANIME}/Episodes`]: ANIME_EPS,
    'GET /mappings': ({ url }: any) => url.searchParams.get('anilist_id') === '145064' ? { episodes: Object.fromEntries(Array.from({ length: 23 }, (_, i) => [String(i + 1), { seasonNumber: 2, episodeNumber: i + 1 }])), mappings: { thetvdb_id: 377543 } } : 404,
    [`POST /Items/${MOVIE}/PlaybackInfo`]: ({ body }: any) => ({ MediaSources: body.EnableDirectPlay ? [source(MOVIE)] : [transcoded(MOVIE, body.StartTimeTicks)], PlaySessionId: 'sess1' }),
    [`POST /Items/${HEVC}/PlaybackInfo`]: ({ body }: any) => ({ MediaSources: [transcoded(HEVC, body.StartTimeTicks)], PlaySessionId: 'sess2' }),
    [`POST /Items/${PGS}/PlaybackInfo`]: { MediaSources: [source(PGS, { SupportsDirectPlay: false, TranscodingUrl: `/videos/${PGS}/master.m3u8?api_key=${KEY}`, TranscodingSubProtocol: 'hls' })], PlaySessionId: 'sess3' },
    'POST /Sessions/Playing': 204, 'POST /Sessions/Playing/Progress': 204, 'POST /Sessions/Playing/Stopped': 204,
  }
  const stub = stubFetch(routes)
  const sent: unknown[] = [], opened: string[] = []
  const h: Record<string, (...a: any[]) => any> = {}
  const handle = (c: string, fn: any) => { h[c] = fn }
  registerPlayHandlers(registerServerHandlers({ tvdbId: async () => null }, undefined, { handle, fetch: stub.fetch }), { handle, openExternal: url => { opened.push(url) } })
  const ipc = async (name: string, ...args: any[]) => { const r = await h[name](null, ...args); sent.push(r); return r }
  const last = (key: string) => stub.calls.filter(c => c.key === key).at(-1)!

  console.log('\n[Handlers, end to end (stubbed fetch)]')
  await test('without Jellyfin set up nothing is asked and nothing is available', async () => {
    assert.deepEqual(await ipc('play:available', [movie, tv, anime]), {})
    assert.deepEqual([(await ipc('play:open', movie, 1)).reason, (await ipc('play:users')).reason], ['not-set', 'not-set'])
    assert.deepEqual([await ipc('play:report', 'start', { itemId: MOVIE, sourceId: MOVIE, position: 0 }), await ipc('play:played', MOVIE), await ipc('play:subtitle', MOVIE, MOVIE, 3), await ipc('play:openWeb', MOVIE)], [false, false, null, false])
    assert.equal(stub.calls.length, 0)
  })
  await test('"Watch as": with two users one has to be picked; the choice is saved with the server and survives; an unknown user is not saved', async () => {
    assert.equal(saveService(loadConfig(), 'jellyfin', { url: BASE, key: KEY }).ok, true)
    const u = await ipc('play:users')
    assert.deepEqual([u.ok, u.users.map((x: any) => x.name), u.user], [true, ['kavish', 'guest'], null])
    assert.equal((await ipc('play:open', movie, 1)).reason, 'no-user')
    assert.deepEqual(await ipc('play:available', [movie]), {})
    assert.equal((await ipc('play:setUser', id('9'))).jellyfin.user, undefined)
    assert.equal((await ipc('play:setUser', '../x')).jellyfin.user, undefined)
    assert.equal((await ipc('play:setUser', USER)).jellyfin.user, USER)
    assert.deepEqual([loadConfig().jellyfin!.user, loadConfig().jellyfin!.key, (await ipc('play:users')).user], [USER, KEY, USER])
    // Another address: the user ids belong to the old server.
    const cfg = loadConfig()
    saveService(cfg, 'jellyfin', { url: 'http://192.168.1.51:8096', key: KEY })
    assert.equal(loadConfig().jellyfin!.user, undefined)
    saveService(cfg, 'jellyfin', { url: BASE, key: KEY }); await ipc('play:setUser', USER)
  })
  await test('exactly one user: that one, without picking', async () => {
    routes['GET /Users'] = [users[0]]
    await h['server:save'](null, 'jellyfin', { url: 'http://192.168.1.51:8096', key: KEY }) // another address forgets the user and the remembered lists
    await h['server:save'](null, 'jellyfin', { url: BASE, key: KEY })
    assert.equal(loadConfig().jellyfin!.user, undefined)
    assert.equal((await ipc('play:users')).user, USER)
    assert.equal((await ipc('play:open', movie, 1)).ok, true)
    routes['GET /Users'] = users
    await ipc('play:setUser', USER)
  })
  await test('availability: one library request for any number of rows, asked as the chosen user, with provider ids', async () => {
    stub.calls.length = 0
    assert.deepEqual(await ipc('play:available', [movie, hevc, hls, gone, tv, anime, unmapped, animeMovie, 999999, 'x', null]), { [movie]: true, [hevc]: true, [hls]: true, [tv]: true })
    const items = stub.calls.filter(c => c.path === '/Items')
    assert.equal(items.length, 1)
    assert.deepEqual([items[0].query.get('userId'), items[0].query.get('recursive'), items[0].query.get('includeItemTypes'), items[0].query.get('fields')], [USER, 'true', 'Movie,Series', 'ProviderIds'])
    await ipc('play:available', [movie]); await ipc('play:available', [tv, anime])
    assert.equal(stub.calls.filter(c => c.path === '/Items').length, 1) // remembered
    // The anime had no TheTVDB id yet: it is looked up in the background (ani.zip), after which it is available too.
    for (let i = 0; i < 40 && !getAnimeRow(anime).tvdb_id; i++) await new Promise(r => setTimeout(r, 50))
    assert.deepEqual([getAnimeRow(anime).tvdb_id, getAnimeRow(anime).tvdb_season], [377543, 2])
    assert.deepEqual(await ipc('play:available', [anime, unmapped, animeMovie]), { [anime]: true })
    routes['GET /Items'] = 'throw'; await h['server:save'](null, 'jellyfin', { url: BASE, key: '' }) // remembered lists dropped
    await ipc('play:setUser', USER)
    assert.deepEqual(await ipc('play:available', [movie, tv]), {}) // not answering → unknown → as without a server
    routes['GET /Items'] = ITEMS
  })
  await test('a movie that plays as it is: found by TMDB id, key-less address, Jellyfin\'s position when Senpai has none', async () => {
    const r = await ipc('play:open', movie, 1)
    assert.deepEqual([r.ok, r.itemId, r.mode, r.start, r.duration, r.playSessionId, r.sourceId, r.audioIndex], [true, MOVIE, 'direct', 1200, 8340, 'sess1', MOVIE, 1])
    assert.equal(r.url, `${BASE}/Videos/${MOVIE}/stream.mkv?static=true&mediaSourceId=${MOVIE}&deviceId=${deviceId()}&Tag=abc123`)
    assert.deepEqual([r.subtitles.length, r.imageSubs, r.audio.length], [2, 2, 2])
    const asked = last(`POST /Items/${MOVIE}/PlaybackInfo`)
    assert.deepEqual([asked.query.get('userId'), asked.body.UserId, asked.body.EnableDirectPlay, asked.body.StartTimeTicks, asked.body.DeviceProfile.Name], [USER, USER, true, 1200 * TICKS, 'Home Media'])
    assert.equal((await ipc('play:open', movie, 1, { resume: { t: 300, d: 8340 } })).start, 300) // Senpai's own position wins
    assert.equal((await ipc('play:open', movie, 1, { resume: { t: 300, d: 8340 }, seek: 4000 })).start, 4000)
  })
  await test('a file that has to be converted: one progressive stream from the wanted position, the key taken out of its address', async () => {
    const r = await ipc('play:open', hevc, 1, { seek: 600 })
    assert.deepEqual([r.ok, r.mode, r.start, r.playSessionId], [true, 'transcode', 600, 'sess2'])
    const u = new URL(r.url)
    assert.deepEqual([u.origin, u.pathname, u.searchParams.get('StartTimeTicks'), u.searchParams.has('api_key')], [BASE, `/videos/${HEVC}/stream.mp4`, String(600 * TICKS), false])
    assert.ok(!r.url.includes(KEY) && !r.url.includes('***'))
    // The file as it is did not play / another audio track: the server is asked for a stream instead.
    assert.equal((await ipc('play:open', movie, 1, { convert: true })).mode, 'transcode')
    const audio = await ipc('play:open', movie, 1, { audio: 2, sourceId: MOVIE, seek: 50 })
    const asked = last(`POST /Items/${MOVIE}/PlaybackInfo`)
    assert.deepEqual([audio.mode, audio.audioIndex, asked.body.EnableDirectPlay, asked.body.AudioStreamIndex, asked.body.MediaSourceId], ['transcode', 2, false, 2, MOVIE])
  })
  await test('an HEVC file: played as it is when this PC plays HEVC, converted (and said so, with the reason) when it does not; AC3 sound never costs a video conversion', async () => {
    // The stub decides as Jellyfin does (StreamBuilder): direct when the codecs are in the direct-play list; else a stream
    // in which the video is copied when its codec is in the conversion's list and passes the bit-depth condition.
    const file = { video: 'hevc', depth: 10, audio: 'aac' }
    const old = routes[`POST /Items/${HEVC}/PlaybackInfo`]
    routes[`POST /Items/${HEVC}/PlaybackInfo`] = ({ body }: any) => {
      const p = body.DeviceProfile, fits = (list: string) => list.split(',').includes(file.video) && Number(p.CodecProfiles.find((c: any) => c.Codec === file.video)?.Conditions.find((c: any) => c.Property === 'VideoBitDepth')?.Value ?? 99) >= file.depth
      const streams = { MediaStreams: [{ Type: 'Video', Index: 0, Codec: file.video, BitDepth: file.depth }, { Type: 'Audio', Index: 1, Codec: file.audio, IsDefault: true }] }
      const sound = p.DirectPlayProfiles[0].AudioCodec.split(',').includes(file.audio)
      if (body.EnableDirectPlay && fits(p.DirectPlayProfiles[0].VideoCodec) && sound) return { MediaSources: [source(HEVC, streams)], PlaySessionId: 's' }
      const copy = body.AllowVideoStreamCopy && fits(p.TranscodingProfiles[0].VideoCodec)
      const reasons = [...(copy ? [] : [fits(`${file.video}`) || !p.TranscodingProfiles[0].VideoCodec.includes(file.video) ? 'VideoCodecNotSupported' : 'VideoBitDepthNotSupported']), ...(sound ? [] : ['AudioCodecNotSupported'])]
      return { MediaSources: [{ ...transcoded(HEVC, body.StartTimeTicks), ...streams, TranscodingUrl: `${transcodingUrl(HEVC, body.StartTimeTicks).replace(/&TranscodeReasons=[^&]*/, '')}&TranscodeReasons=${reasons.join(',')}` }], PlaySessionId: 's' }
    }
    const open = (caps?: any, extra: any = {}) => ipc('play:open', hevc, 1, { ...(caps ? { caps } : {}), ...extra })
    const all = { hevc: true, hevc10: true, uhd: false }, main = { hevc: true, hevc10: false, uhd: false }
    // 10-bit HEVC + AAC
    assert.deepEqual([(await open(all)).mode, (await open(all)).converting], ['direct', undefined])
    for (const caps of [undefined, { hevc: false, hevc10: false, uhd: false }, main, { hevc: 'true', hevc10: 'true' }, { hevc10: true }]) {
      const r = await open(caps)
      assert.deepEqual([r.mode, r.converting], ['transcode', { video: true, why: 'HEVC (H.265) 10-bit video' }], JSON.stringify(caps))
    }
    const asked = last(`POST /Items/${HEVC}/PlaybackInfo`)
    assert.deepEqual([asked.body.AllowVideoStreamCopy, asked.body.AllowAudioStreamCopy, asked.body.EnableDirectStream, asked.body.DeviceProfile.TranscodingProfiles[0].VideoCodec], [true, true, true, 'h264'])
    // 8-bit HEVC
    file.depth = 8
    assert.deepEqual([(await open(main)).mode, (await open()).converting.video], ['direct', true])
    // HEVC + E-AC3 on a PC that plays HEVC: a stream, but the picture is copied — only the sound is converted.
    file.audio = 'eac3'
    assert.deepEqual([(await open(main)).mode, (await open(main)).converting], ['transcode', { video: false, why: 'E-AC3 audio' }])
    assert.deepEqual((await open()).converting, { video: true, why: 'HEVC (H.265) video' })
    // H.264 + AC3, on any PC: never a video conversion.
    file.video = 'h264'; file.audio = 'ac3'
    for (const caps of [undefined, main, all]) assert.deepEqual((await open(caps)).converting, { video: false, why: 'AC3 audio' }, JSON.stringify(caps))
    // The file as it is failed in the player (`convert`): HEVC is no longer claimed, so the picture is really converted.
    file.video = 'hevc'; file.audio = 'aac'
    const again = await open(all, { convert: true })
    assert.deepEqual([again.mode, again.converting.video, last(`POST /Items/${HEVC}/PlaybackInfo`).body.DeviceProfile.TranscodingProfiles[0].VideoCodec, last(`POST /Items/${HEVC}/PlaybackInfo`).body.EnableDirectPlay], ['transcode', true, 'h264', false])
    routes[`POST /Items/${HEVC}/PlaybackInfo`] = old
  })
  await test('only an HLS playlist on offer: "needs a format this player can\'t handle", with the item for Open in Jellyfin', async () => {
    const r = await ipc('play:open', hls, 1)
    assert.deepEqual([r.ok, r.reason, r.message, r.itemId], [false, 'unsupported', "This file needs a format this player can't handle", PGS])
    assert.equal(await ipc('play:openWeb', PGS), true)
    assert.deepEqual(opened, [`${BASE}/web/#/details?id=${PGS}`])
    assert.deepEqual([await ipc('play:openWeb', 'https://evil.example'), await ipc('play:openWeb', '../x'), opened.length], [false, false, 1])
  })
  await test('a TV episode: the series by TVDB / TMDB id, the file by season and episode number', async () => {
    assert.equal((await ipc('play:open', tv, 1)).reason, 'error') // no PlaybackInfo route for it in the stub: found, then the server said no
    const asked = stub.calls.filter(c => /\/Items\/[0-9a-f]+\/PlaybackInfo/.test(c.path)).at(-1)!
    assert.equal(asked.path, `/Items/${mapJfEpisodes(SHOW_EPS)[0].id}/PlaybackInfo`)
    await ipc('play:open', tv, 3) // S01E03 is in the file E02-E03
    assert.equal(stub.calls.at(-1)!.path, `/Items/${mapJfEpisodes(SHOW_EPS)[1].id}/PlaybackInfo`)
    await ipc('play:open', tv, 10) // absolute 10 = S02E01
    assert.equal(stub.calls.at(-1)!.path, `/Items/${mapJfEpisodes(SHOW_EPS)[2].id}/PlaybackInfo`)
    assert.deepEqual([(await ipc('play:open', tv, 4)).reason, (await ipc('play:open', tv, 9)).reason], ['absent', 'absent']) // no file / only listed as missing
    assert.equal((await ipc('play:open', tv, 13)).reason, 'unmatched') // Senpai has no such episode
    assert.equal(last(`GET /Shows/${SHOW}/Episodes`).query.get('userId'), USER)
  })
  await test('an anime episode: through the ani.zip mapping to its place in the TVDB series; no mapping → not matched, never guessed', async () => {
    const eps = mapJfEpisodes(ANIME_EPS)
    routes[`POST /Items/${eps[0].id}/PlaybackInfo`] = { MediaSources: [source(eps[0].id, { RunTimeTicks: 1440 * TICKS })], PlaySessionId: 'sess4' }
    const r = await ipc('play:open', anime, 3) // entry episode 3 = S02E03
    assert.deepEqual([r.ok, r.itemId, r.start, r.duration], [true, eps[0].id, 600, 1440])
    assert.equal((await ipc('play:open', anime, 4)).reason, 'absent') // mapped, no file
    assert.equal((await ipc('play:open', anime, 30)).reason, 'unmatched') // the mapping has no episode 30
    const before = stub.calls.length
    assert.deepEqual([(await ipc('play:open', unmapped, 1)).reason, (await ipc('play:open', animeMovie, 1)).reason], ['unmatched', 'unmatched'])
    assert.ok(stub.calls.slice(before).every(c => !c.path.includes('PlaybackInfo') && !c.path.includes('/Shows/')))
    routes['GET /mappings'] = 'throw'
    const offline = call('db:upsertAnime', { anilist_id: 999003, title: 'Asked while offline', episodes_total: 12, format: 'TV' })
    assert.equal((await ipc('play:open', offline, 1)).reason, 'error') // could not ask is not "no match"
    // ...also for a row matched earlier, whatever season was saved with it: without the live mapping nothing is
    // guessed (the saved season does not say where in it the entry's episodes start), and no file is asked for.
    const saved = call('db:upsertAnime', { anilist_id: 999004, title: 'Matched earlier, one season', episodes_total: 23, format: 'TV' })
    setTvdbId(saved, 377543, 2)
    const spread = call('db:upsertAnime', { anilist_id: 999005, title: 'Matched earlier, not one season', episodes_total: 23, format: 'TV' })
    setTvdbId(spread, 377543, -1)
    const noSeason = call('db:upsertAnime', { anilist_id: 999006, title: 'Matched before the season was kept', episodes_total: 23, format: 'TV' })
    setTvdbId(noSeason, 377543)
    const mark = stub.calls.length
    for (const row of [saved, spread, noSeason]) {
      const r = await ipc('play:open', row, 3)
      assert.deepEqual([r.ok, r.reason, /ani\.zip is not answering/.test(r.message)], [false, 'error', true], String(row))
    }
    assert.ok(stub.calls.slice(mark).every(c => !c.path.includes('PlaybackInfo')))
    assert.deepEqual([(await ipc('play:open', gone, 1)).reason, (await ipc('play:open', 999999, 1)).reason, (await ipc('play:open', movie, 0)).reason, (await ipc('play:open', movie, 'x')).reason], ['absent', 'error', 'error', 'error'])
  })
  await test('the same movie twice on the server: a copy that plays as it is is preferred to converting the first; a stream being replaced stays with its copy', async () => {
    const two = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 7777, title: 'Oppenheimer', episodes_total: 1 })
    routes[`POST /Items/${TWO_A}/PlaybackInfo`] = ({ body }: any) => ({ MediaSources: [transcoded(TWO_A, body.StartTimeTicks)], PlaySessionId: 'sessA' })
    routes[`POST /Items/${TWO_B}/PlaybackInfo`] = ({ body }: any) => ({ MediaSources: body.EnableDirectPlay ? [source(TWO_B)] : [transcoded(TWO_B, body.StartTimeTicks)], PlaySessionId: 'sessB' })
    const r = await ipc('play:open', two, 1)
    assert.deepEqual([r.ok, r.itemId, r.mode, r.playSessionId, r.sourceId], [true, TWO_B, 'direct', 'sessB', TWO_B])
    // Seeking / another audio track / conversion of the copy that is playing: that copy only.
    stub.calls.length = 0
    const again = await ipc('play:open', two, 1, { itemId: TWO_B, convert: true, seek: 100 })
    assert.deepEqual([again.itemId, again.mode, again.start], [TWO_B, 'transcode', 100])
    assert.deepEqual(stub.calls.filter(c => c.path.includes('PlaybackInfo')).map(c => c.path), [`/Items/${TWO_B}/PlaybackInfo`])
    assert.equal((await ipc('play:open', two, 1, { itemId: '../x' })).itemId, TWO_B) // not an id of this movie: chosen as on a first open
    // The other copy cannot be asked about / can only be converted too: the first one listed, converted.
    routes[`POST /Items/${TWO_B}/PlaybackInfo`] = 500
    assert.deepEqual([(await ipc('play:open', two, 1)).itemId, (await ipc('play:open', two, 1)).mode], [TWO_A, 'transcode'])
    routes[`POST /Items/${TWO_B}/PlaybackInfo`] = ({ body }: any) => ({ MediaSources: [transcoded(TWO_B, body.StartTimeTicks)], PlaySessionId: 'sessB' })
    assert.equal((await ipc('play:open', two, 1)).itemId, TWO_A)
    // Several versions inside ONE item (MediaSources): the one that plays as it is, not the first listed.
    const V2 = 'ef'.repeat(16)
    routes[`POST /Items/${TWO_A}/PlaybackInfo`] = { MediaSources: [transcoded(TWO_A), source(V2)], PlaySessionId: 'sessA' }
    const multi = await ipc('play:open', two, 1)
    assert.deepEqual([multi.itemId, multi.sourceId, multi.mode], [TWO_A, V2, 'direct'])
  })
  await test('settings are changed one field at a time: a service whose key cannot be read just now is not lost; a saved user the server no longer has is not shown as chosen', async () => {
    const raw = () => JSON.parse(getAppState('home_server')!)
    const broken = { url: 'http://192.168.1.60:8989', key: 'enc:AAAA', root: '/tv' } // e.g. the keychain did not open this time
    setAppState('home_server', JSON.stringify({ ...raw(), sonarr: broken }))
    assert.equal(loadConfig().sonarr, undefined)
    const key = raw().jellyfin.key
    assert.equal((await ipc('play:setUser', USER2)).jellyfin.user, USER2)
    assert.deepEqual([raw().sonarr, raw().jellyfin.user, raw().jellyfin.key, loadConfig().jellyfin!.key], [broken, USER2, key, KEY])
    saveService(loadConfig(), 'radarr', { url: 'http://192.168.1.60:7878', key: KEY }) // (saving a whole service does rewrite: put the row back)
    setAppState('home_server', JSON.stringify({ ...raw(), sonarr: broken }))
    await h['server:setOptions'](null, 'radarr', { root: '/movies', profile: 6, profileName: 'HD' })
    assert.deepEqual([raw().sonarr, raw().radarr.root, raw().radarr.profile, loadConfig().radarr!.key, raw().jellyfin.user], [broken, '/movies', 6, KEY, USER2])
    await h['server:setOptions'](null, 'radarr', {}) // cleared again
    assert.deepEqual([raw().radarr.root, raw().radarr.profile, loadConfig().radarr!.key], [undefined, undefined, KEY])
    await h['server:setOptions'](null, 'sonarr', { root: '/x' }) // not readable = not set up: nothing written
    assert.deepEqual(raw().sonarr, broken)
    // Two changes at the same moment (the user while the folders are being saved, several times over): all of them land.
    await ipc('play:setUser', USER)
    await Promise.all([
      ipc('play:setUser', USER2), h['server:setOptions'](null, 'radarr', { root: '/a', profile: 1 }), ipc('play:setUser', USER2),
      h['server:setOptions'](null, 'radarr', { root: '/films', profile: 9, profileName: 'UHD' }), ipc('play:setUser', USER2),
    ])
    assert.deepEqual([raw().jellyfin.user, raw().radarr.root, raw().radarr.profile, raw().radarr.profileName, raw().sonarr, loadConfig().jellyfin!.key, loadConfig().radarr!.key], [USER2, '/films', 9, 'UHD', broken, KEY, KEY])
    setAppState('home_server', JSON.stringify({ jellyfin: raw().jellyfin }))
  })
  await test('a saved user the server no longer has is not used: not shown as chosen, not played as; the only user left is, with several nobody', async () => {
    assert.deepEqual([pickUser([{ id: USER }, { id: USER2 }], USER), pickUser([{ id: USER }, { id: USER2 }], id('9')), pickUser([{ id: USER2 }], USER), pickUser([{ id: USER }, { id: USER2 }], null), pickUser([{ id: USER }], undefined), pickUser([], USER), pickUser([{ id: USER }, { id: USER2 }], '../x')], [USER, null, USER2, null, USER, null, null])
    await ipc('play:setUser', USER)
    // (Saving the server again drops the remembered user list and keeps the choice.)
    const again = async () => { await h['server:save'](null, 'jellyfin', { url: BASE, key: '' }) }
    const third = { Id: id('3'), Name: 'kid', Policy: {} }
    routes['GET /Users'] = [users[1], third]; await again()
    assert.equal(loadConfig().jellyfin!.user, USER) // still saved, no longer on the server
    const u = await ipc('play:users')
    assert.deepEqual([u.users.map((x: any) => x.name), u.user], [['guest', 'kid'], null])
    stub.calls.length = 0
    assert.equal((await ipc('play:open', movie, 1)).reason, 'no-user')
    assert.deepEqual([await ipc('play:available', [movie]), await ipc('play:played', MOVIE)], [{}, false])
    assert.ok(stub.calls.every(c => !c.url.includes(USER) && c.path === '/Users'), stub.calls.map(c => c.key).join())
    // Only one user left: that one, for Settings and for playback alike.
    routes['GET /Users'] = [users[1]]; await again()
    assert.equal((await ipc('play:users')).user, USER2)
    assert.equal((await ipc('play:open', movie, 1)).ok, true)
    assert.deepEqual([last(`POST /Items/${MOVIE}/PlaybackInfo`).body.UserId, last('GET /Items').query.get('userId')], [USER2, USER2])
    routes['GET /Users'] = users; await again()
    assert.equal((await ipc('play:users')).user, USER)
  })
  await test('reports: start / progress / stopped to the session, and the position to the user\'s data (an API-key session has no user)', async () => {
    const r = { itemId: MOVIE, sourceId: MOVIE, playSessionId: 'sess1', position: 90, paused: false, mode: 'direct' }
    stub.calls.length = 0
    assert.equal(await ipc('play:report', 'start', r), true)
    assert.deepEqual(stub.calls.map(c => c.key), ['POST /Sessions/Playing'])
    assert.deepEqual(stub.calls[0].body, { ItemId: MOVIE, MediaSourceId: MOVIE, PlaySessionId: 'sess1', PositionTicks: 90 * TICKS, IsPaused: false, CanSeek: true, PlayMethod: 'DirectPlay' })
    routes[`POST /UserItems/${MOVIE}/UserData`] = { PlaybackPositionTicks: 100 * TICKS, Played: false }
    assert.equal(await ipc('play:report', 'progress', { ...r, position: 100, paused: true }), true)
    assert.deepEqual(last('POST /Sessions/Playing/Progress').body.IsPaused, true)
    assert.deepEqual([last(`POST /UserItems/${MOVIE}/UserData`).body, last(`POST /UserItems/${MOVIE}/UserData`).query.get('userId')], [{ PlaybackPositionTicks: 100 * TICKS }, USER])
    stub.calls.length = 0
    assert.equal(await ipc('play:report', 'stop', { ...r, position: 8000, watched: true }), true) // marked as played: the position is not written over it
    assert.deepEqual(stub.calls.map(c => c.key), ['POST /Sessions/Playing/Stopped'])
    assert.equal(stub.calls[0].body.PlaySessionId, 'sess1') // what ends a conversion
    routes['POST /Sessions/Playing/Progress'] = 500
    assert.equal(await ipc('play:report', 'progress', r), false)
    assert.deepEqual([await ipc('play:report', 'delete', r), await ipc('play:report', 'progress', { ...r, itemId: '../../Users' }), await ipc('play:report', 'progress', null)], [false, false, false])
  })
  await test('watched: marked as played for the chosen user', async () => {
    routes[`POST /UserPlayedItems/${MOVIE}`] = { Played: true, PlaybackPositionTicks: 0 }
    assert.equal(await ipc('play:played', MOVIE), true)
    assert.equal(last(`POST /UserPlayedItems/${MOVIE}`).query.get('userId'), USER)
    assert.deepEqual([await ipc('play:played', HEVC), await ipc('play:played', '../x')], [false, false]) // the server said no / not an id
  })
  await test('subtitles: a text track as WebVTT, moved when the stream was started later; anything else is not handed on', async () => {
    const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n'
    routes[`GET /Videos/${MOVIE}/${MOVIE}/Subtitles/3/Stream.vtt`] = vtt
    assert.equal(await ipc('play:subtitle', MOVIE, MOVIE, 3), vtt)
    assert.equal(last(`GET /Videos/${MOVIE}/${MOVIE}/Subtitles/3/Stream.vtt`).query.has('startPositionTicks'), false)
    await ipc('play:subtitle', MOVIE, MOVIE, 3, 600)
    assert.equal(last(`GET /Videos/${MOVIE}/${MOVIE}/Subtitles/3/Stream.vtt`).query.get('startPositionTicks'), String(600 * TICKS))
    routes[`GET /Videos/${MOVIE}/${MOVIE}/Subtitles/4/Stream.vtt`] = '<html>login</html>'
    assert.deepEqual([await ipc('play:subtitle', MOVIE, MOVIE, 4), await ipc('play:subtitle', MOVIE, MOVIE, 5), await ipc('play:subtitle', MOVIE, '../x', 3), await ipc('play:subtitle', MOVIE, MOVIE, '3')], [null, null, null, null])
  })
  await test('the key never leaves the main process: not in any answer to the renderer, not in any address; only in the header, only to Jellyfin', () => {
    assert.ok(sent.length > 40)
    assert.ok(!JSON.stringify(sent).includes(KEY))
    assert.ok(stub.calls.every(c => !c.url.includes(KEY) && !JSON.stringify(c.body ?? '').includes(KEY)))
    for (const c of stub.calls) assert.equal(JSON.stringify(c.headers).includes(KEY), !c.url.includes('ani.zip'), c.url) // ani.zip never sees it
    assert.ok(!opened.join().includes(KEY))
  })
  fs.rmSync(dir, { recursive: true, force: true })
}

async function main() {
  await pure()
  await renderer()
  await handlers()
}

main().catch(e => { failed++; console.log(`  ✕ tests crashed\n      ${e?.stack ?? e}`) }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

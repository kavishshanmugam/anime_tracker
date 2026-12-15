// Tests for the home-server connection (Sonarr, Radarr, Jellyfin): the address check, the client (stubbed fetch only —
// no server is contacted), status mapping, the add requests, TVDB id storage and that API keys stay in the main process.
// Fixtures are written from the Sonarr / Radarr OpenAPI documents (field names of SeriesResource, EpisodeResource,
// QueueResource, MovieResource, RootFolderResource, QualityProfileResource, SystemResource) and Jellyfin's server source
// (PublicSystemInfo, VirtualFolderInfo, ItemCounts). Run: npm run test:server
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { getAnimeRow, getAppState, initDatabase, registerAllHandlers, setAppState, setTvdbId } from '../electron/database'
import {
  MAX_BYTES, ServerError, checkAddress, createServers, loadConfig, mapAniZip, mapEpisodes, mapMovieItem, mapQueue, mapSeries, movieStatus, ownedEpisodes,
  publicConfig, registerServerHandlers, rootFor, saveService, seriesStatus, tvdbFor, validationMessage, type ServerConfig,
} from '../electron/home-server'
import { createTmdb } from '../electron/tmdb'
import { checkTracked, groupRecent, loadRejected, loadTracked, mapImports, readyNotes, registerWatchHandlers } from '../electron/server-watch'
import { queueLabel, serverLabel, timeLeft } from '../src/lib/server'

let passed = 0, failed = 0
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
}

const KEY = '0123456789abcdef0123456789abcdef', KEY2 = 'fedcba9876543210fedcba9876543210'
const CFG: ServerConfig = {
  sonarr: { url: 'http://192.168.1.50:8989', key: KEY, root: '/tv', rootAnime: '/anime', profile: 4, profileName: 'HD-1080p' },
  radarr: { url: 'http://192.168.1.50:7878', key: KEY, root: '/movies', profile: 6 },
  jellyfin: { url: 'http://192.168.1.50:8096', key: KEY2 },
}

// ---------------------------------------------------------------- fixtures

const stats = (files: number, total: number) => ({ episodeFileCount: files, episodeCount: total, totalEpisodeCount: total, sizeOnDisk: files * 1e9, releaseGroups: [], percentOfEpisodes: total ? files / total * 100 : 0 })
const SERIES = {
  id: 12, title: 'Jujutsu Kaisen', sortTitle: 'jujutsu kaisen', status: 'continuing', ended: false, overview: '…', images: [], year: 2020, path: '/anime/Jujutsu Kaisen',
  qualityProfileId: 4, seasonFolder: true, monitored: true, tvdbId: 377543, tmdbId: 95479, seriesType: 'anime', titleSlug: 'jujutsu-kaisen', rootFolderPath: '/anime/', tags: [],
  seasons: [
    { seasonNumber: 0, monitored: false, statistics: stats(1, 3) },
    { seasonNumber: 1, monitored: true, statistics: stats(24, 24) },
    { seasonNumber: 2, monitored: true, statistics: stats(5, 23) },
  ],
  statistics: { seasonCount: 2, ...stats(30, 50) },
}
const SERIES2 = { ...SERIES, id: 13, title: 'Severance', tvdbId: 371980, seriesType: 'standard', monitored: false, seasons: [{ seasonNumber: 1, monitored: false, statistics: stats(2, 9) }] }
const EPISODES = [
  { id: 1, seriesId: 12, tvdbId: 1, seasonNumber: 0, episodeNumber: 1, title: 'Special', hasFile: true, monitored: false },
  ...Array.from({ length: 24 }, (_, i) => ({ id: 100 + i, seriesId: 12, seasonNumber: 1, episodeNumber: i + 1, absoluteEpisodeNumber: i + 1, title: `E${i + 1}`, hasFile: true, monitored: true })),
  ...Array.from({ length: 23 }, (_, i) => ({ id: 200 + i, seriesId: 12, seasonNumber: 2, episodeNumber: i + 1, absoluteEpisodeNumber: 25 + i, title: `E${i + 1}`, hasFile: i < 5, monitored: true })),
]
const MOVIE = { id: 3, title: 'Fight Club', sortTitle: 'fight club', status: 'released', year: 1999, path: '/movies/Fight Club (1999)', qualityProfileId: 6, hasFile: true, monitored: true, minimumAvailability: 'released', isAvailable: true, tmdbId: 550, imdbId: 'tt0137523', titleSlug: '550', rootFolderPath: '/movies/', sizeOnDisk: 9e9 }
const MOVIE2 = { ...MOVIE, id: 4, title: 'Dune: Part Two', tmdbId: 693134, hasFile: false, sizeOnDisk: 0 }
const queueRecord = (o: any) => ({ id: 900, size: 1000, sizeleft: 600, title: 'Jujutsu.Kaisen.S02E06.1080p', status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', statusMessages: [], errorMessage: null, timeleft: '00:12:34', protocol: 'torrent', downloadClient: 'qBittorrent', ...o })
const SONARR_QUEUE = { page: 1, pageSize: 200, sortKey: 'timeleft', sortDirection: 'ascending', totalRecords: 2, records: [
  queueRecord({ seriesId: 12, episodeId: 205, seasonNumber: 2, series: { id: 12, title: 'Jujutsu Kaisen' }, episode: { seasonNumber: 2, episodeNumber: 6, title: 'It’s Like That' } }),
  queueRecord({ id: 901, seriesId: 12, seasonNumber: 2, size: 2000, sizeleft: 0, series: { id: 12, title: 'Jujutsu Kaisen' }, episode: { seasonNumber: 2, episodeNumber: 7, title: 'Evening Festival' }, status: 'completed', trackedDownloadStatus: 'warning', trackedDownloadState: 'importBlocked', statusMessages: [{ title: 'Jujutsu.Kaisen.S02E07', messages: ['No files found are eligible for import'] }], timeleft: '00:00:00' }),
] }
const RADARR_QUEUE = { page: 1, pageSize: 200, totalRecords: 1, records: [queueRecord({ id: 77, movieId: 4, movie: { id: 4, title: 'Dune: Part Two' }, size: 8000, sizeleft: 2000, timeleft: '1.02:03:04' })] }
const SONARR_STATUS = { appName: 'Sonarr', instanceName: 'Sonarr', version: '4.0.14.2939', isDocker: true, urlBase: '', branch: 'main', authentication: 'forms' }
const RADARR_STATUS = { ...SONARR_STATUS, appName: 'Radarr', instanceName: 'Radarr', version: '5.21.1.9799' }
const JELLYFIN_INFO = { LocalAddress: 'http://192.168.1.50:8096', ServerName: 'laptop', Version: '10.10.7', ProductName: 'Jellyfin Server', OperatingSystem: '', Id: 'abc', StartupWizardCompleted: true }
const ROOTS = [{ id: 1, path: '/tv', accessible: true, freeSpace: 5e11, unmappedFolders: [] }, { id: 2, path: '/anime', accessible: true, freeSpace: 5e11 }, { id: 3, path: 7 }, null]
const PROFILES = [{ id: 1, name: 'Any', upgradeAllowed: false, cutoff: 1, items: [] }, { id: 4, name: 'HD-1080p' }, { id: 'x', name: 'bad' }, { id: 5 }]
const LOOKUP = { title: 'Severance', sortTitle: 'severance', status: 'continuing', overview: '…', images: [{ coverType: 'poster', remoteUrl: 'https://artworks.thetvdb.com/x.jpg' }], seasons: [{ seasonNumber: 1, monitored: true }], year: 2022, qualityProfileId: 0, languageProfileId: 0, seasonFolder: false, monitored: false, tvdbId: 371980, tvRageId: 0, tvMazeId: 44933, seriesType: 'standard', cleanTitle: 'severance', imdbId: 'tt11280740', titleSlug: 'severance', folder: 'Severance', genres: ['Drama'], tags: [], added: '0001-01-01T00:00:00Z' }
const MOVIE_LOOKUP = { title: 'Dune: Part Two', originalTitle: 'Dune: Part Two', sortTitle: 'dune part two', status: 'released', overview: '…', images: [], year: 2024, qualityProfileId: 0, monitored: false, minimumAvailability: 'released', isAvailable: true, folderName: '', runtime: 167, cleanTitle: 'duneparttwo', imdbId: 'tt15239678', tmdbId: 693134, titleSlug: '693134', folder: 'Dune Part Two (2024)', genres: [], tags: [], added: '0001-01-01T00:00:00Z' }
// ani.zip, as the app's episode list already reads it (checked against a live answer): an AniList entry that is season 2 of a TVDB series.
const ANIZIP = {
  titles: { en: 'JUJUTSU KAISEN Season 2' }, episodeCount: 23, specialCount: 0,
  episodes: { ...Object.fromEntries(Array.from({ length: 23 }, (_, i) => [String(i + 1), { tvdbShowId: 377543, tvdbId: 9000784 + i, seasonNumber: 2, episodeNumber: i + 1, absoluteEpisodeNumber: 25 + i, title: { en: `E${i + 1}` } }])), S1: { seasonNumber: 0, episodeNumber: 4 } },
  mappings: { animeplanet_id: 'jujutsu-kaisen-season-2', kitsu_id: 45857, mal_id: 51009, type: 'TV', anilist_id: 145064, anidb_id: 17196, thetvdb_id: 377543, imdb_id: 'tt12343534', themoviedb_id: '95479' },
}

// ---------------------------------------------------------------- stub

type Route = unknown | ((req: { url: URL; body: any }) => unknown)
/** Routes are "METHOD /path" → json | status number | 'throw' | 'html' | Response | function of the request. Real Response objects, so the size cap reads a real stream. */
function stubFetch(routes: Record<string, Route>) {
  const calls: { url: string; method: string; key: string; headers: Record<string, string>; body: any; redirect: string; signal: AbortSignal }[] = []
  const fetch = async (url: string, init: any) => {
    const u = new URL(url), key = `${init.method ?? 'GET'} ${u.pathname}`
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ url, method: init.method ?? 'GET', key, headers: init.headers ?? {}, body, redirect: init.redirect, signal: init.signal })
    let r = routes[key]
    if (typeof r === 'function') r = (r as any)({ url: u, body })
    if (r === 'throw') throw new TypeError(`fetch failed: connect ECONNREFUSED ${url} with ${JSON.stringify(init.headers)}`)
    if (r === 'hang') return new Promise<Response>((_, reject) => {
      const alive = setTimeout(() => {}, 10_000) // AbortSignal.timeout's own timer does not keep a bare node process running
      init.signal.addEventListener('abort', () => { clearTimeout(alive); reject(new DOMException('aborted', 'TimeoutError')) })
    })
    if (r === 'html') return new Response('<!doctype html><title>Router login</title>', { status: 200, headers: { 'content-type': 'text/html' } })
    if (r instanceof Response) return r
    if (r === undefined || typeof r === 'number') return new Response(JSON.stringify({ message: 'NotFound' }), { status: (r as number) ?? 404 })
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, calls }
}
const reason = async (p: Promise<unknown>) => { try { await p } catch (e) { return e instanceof ServerError ? e.reason : `other: ${e}` } return 'no error' }
const message = async (p: Promise<unknown>) => { try { await p } catch (e: any) { return String(e?.message) } return '' }
const FULL: Record<string, Route> = {
  'GET /api/v3/system/status': ({ url }: any) => url.port === '7878' ? RADARR_STATUS : SONARR_STATUS,
  'GET /api/v3/rootfolder': ROOTS, 'GET /api/v3/qualityprofile': PROFILES,
  'GET /api/v3/series': [SERIES, SERIES2], 'GET /api/v3/movie': [MOVIE, MOVIE2],
  'GET /api/v3/episode': ({ url }: any) => url.searchParams.get('seriesId') === '12' ? EPISODES : Array.from({ length: 9 }, (_, i) => ({ id: 300 + i, seriesId: 13, seasonNumber: 1, episodeNumber: i + 1, hasFile: i < 2, monitored: false })),
  'GET /api/v3/queue': ({ url }: any) => url.port === '7878' ? RADARR_QUEUE : SONARR_QUEUE,
  'GET /System/Info': JELLYFIN_INFO,
  'GET /Library/VirtualFolders': [{ Name: 'Movies', Locations: ['/media/movies'], CollectionType: 'movies', ItemId: 'f1' }, { Name: 'Shows', Locations: ['/media/tv'], CollectionType: 'tvshows', ItemId: 'f2' }, { Name: 7 }, null],
  'GET /Items/Counts': { MovieCount: 120, SeriesCount: 40, EpisodeCount: 900, ArtistCount: 0, ItemCount: 1060 },
}

// ---------------------------------------------------------------- address

async function address() {
  console.log('\n[Server address]')
  const ok = (a: string, outside = false) => { const r = checkAddress(a, outside); return r.ok ? r.url : `refused: ${r.message}` }
  const refused = (a: unknown, outside = false) => assert.equal(checkAddress(a, outside).ok, false, `${JSON.stringify(a)}${outside ? ' (outside on)' : ''} should be refused`)
  await test('home-network addresses are accepted: private IPv4 ranges, localhost, single-label and .local names', () => {
    for (const a of ['http://192.168.1.50:8989', 'https://10.0.0.2', 'http://10.255.255.255:1', 'http://172.16.0.1', 'http://172.31.255.255:7878', 'http://169.254.10.20:8096', 'http://localhost:8096', 'http://127.0.0.1:8989', 'http://127.9.9.9', 'http://nas:8989', 'http://media-box', 'http://media.local:8096', 'http://old.laptop.local', 'http://[::1]:8989'])
      assert.equal(ok(a), a)
  })
  await test('the address is normalised: case, trailing slash, trailing dot, an optional URL base', () => {
    assert.equal(ok('  HTTP://NAS:8989/  '), 'http://nas:8989')
    assert.equal(ok('http://192.168.1.50:8989/sonarr/'), 'http://192.168.1.50:8989/sonarr')
    assert.equal(ok('http://192.168.1.5./'), 'http://192.168.1.5')
    assert.equal(ok('http://nas.local.:8989'), 'http://nas.local.:8989')
    assert.equal(ok('http://192.168.1.50:80'), 'http://192.168.1.50') // the default port
  })
  await test('public addresses and look-alikes need the "outside my home network" switch', () => {
    for (const a of ['http://192.168.1.5.evil.com', 'http://192.168.1.5.nip.io:8989', 'http://10.0.0.1.example.org', 'http://localhost.evil.com', 'http://evil.local.com', 'http://local', 'http://sonarr.example.com', 'https://example.com',
      'http://8.8.8.8', 'http://172.32.0.1', 'http://172.15.255.255', 'http://11.0.0.1', 'http://192.169.1.1', 'http://169.255.0.1', 'http://0.0.0.0:8989', 'http://1.2.3', 'http://[fe80::1]:8989', 'http://[fd00::1]', 'http://[2001:db8::1]', 'http://[::ffff:192.168.1.5]']) {
      if (a === 'http://local') { assert.equal(ok(a), a); continue } // a single-label name: that is a home-network name
      refused(a)
      // With the switch on: only over https (the key would cross the internet readable otherwise).
      assert.equal(checkAddress(a.replace(/^http:/, 'https:'), true).ok, true, `${a} over https with the switch on`)
      if (a.startsWith('http:')) assert.match(ok(a, true), /^refused: .*must be reached over https/)
    }
    for (const a of ['http://192.168.1.50:8989', 'http://nas:8989', 'http://localhost:8096']) assert.equal(ok(a, true), a) // a home address stays fine over http, switch on or not
  })
  await test('number tricks are judged by the address they really are', () => {
    assert.equal(ok('http://3232235777:8989'), 'http://192.168.1.1:8989') // 192.168.1.1 written as one number
    assert.equal(ok('http://0x7f.1'), 'http://127.0.0.1')
    assert.equal(ok('http://0300.0250.1.1'), 'http://192.168.1.1')
    refused('http://134744072') // 8.8.8.8
    refused('http://0x08080808')
  })
  await test('never accepted, switch on or off: other schemes, credentials, queries, junk', () => {
    for (const a of ['ftp://192.168.1.5', 'file:///C:/x', 'javascript:alert(1)', 'data:text/html,x', 'ws://192.168.1.5', '//192.168.1.5', '192.168.1.5:8989', 'nas', 'http:/192.168.1.5', 'http:192.168.1.5',
      'http://user:pw@192.168.1.5', 'http://user@192.168.1.5', 'http://192.168.1.5@evil.com', 'http://192.168.1.5:8989@evil.com/', 'http://192.168.1.5\\@evil.com', 'http://evil.com\\.192.168.1.5', 'http://192.168.1.5/@x',
      'http://192.168.1.5:8989/?apikey=1', 'http://192.168.1.5/#x', 'http://192.168.1.5:99999', 'http://192.168.1.5:port', 'http://', 'http://.', 'http://192.168.1.5 .evil.com', 'http://192.168.1.5\n.evil.com', 'http://192.168.1.5\t.evil.com','http://192.168.1.5/a b',
      'http://192.168.1.5/a%20b', 'http://' + 'a'.repeat(400), '', '   ', null, undefined, 5, {}, ['http://nas']]) { refused(a); refused(a, true) }
  })
}

// ---------------------------------------------------------------- client

async function client() {
  console.log('\n[Client (stubbed fetch)]')
  const make = (routes: Record<string, Route>, cfg: ServerConfig = CFG, extra: any = {}) => { const s = stubFetch(routes); return { ...s, api: createServers({ fetch: s.fetch as any, config: () => cfg, device: () => DEVICE, ...extra }) } }
  const DEVICE = '3f2b8c1e-5a4d-4e6f-9a7b-0c1d2e3f4a5b' // no database here: the per-install id is covered in test-play.ts

  await test('test connection: name and version; the key goes in a header, never in the URL; redirects are not followed; every request has a time limit', async () => {
    const { api, calls } = make(FULL)
    assert.deepEqual(await api.test('sonarr'), { name: 'Sonarr', version: '4.0.14.2939' })
    assert.deepEqual(await api.test('radarr'), { name: 'Radarr', version: '5.21.1.9799' })
    assert.deepEqual(await api.test('jellyfin'), { name: 'Jellyfin Server', version: '10.10.7' })
    assert.deepEqual(calls.map(c => c.url), ['http://192.168.1.50:8989/api/v3/system/status', 'http://192.168.1.50:7878/api/v3/system/status', 'http://192.168.1.50:8096/System/Info'])
    assert.equal(calls[0].headers['X-Api-Key'], KEY)
    assert.equal(calls[0].headers.Authorization, undefined)
    assert.equal(calls[2].headers.Authorization, `MediaBrowser Client="Home Media", Device="Home Media", DeviceId="${DEVICE}", Version="1", Token="${KEY2}"`) // Jellyfin's session calls need all five
    assert.equal(calls[2].headers['X-Api-Key'], undefined)
    for (const c of calls) { assert.equal(c.redirect, 'error'); assert.ok(c.signal instanceof AbortSignal); assert.ok(!c.url.includes(KEY) && !c.url.includes(KEY2)) }
  })
  await test('a URL base is kept in front of every path', async () => {
    const { api, calls } = make({ 'GET /sonarr/api/v3/system/status': SONARR_STATUS }, { sonarr: { url: 'http://nas:8989/sonarr', key: KEY } })
    await api.test('sonarr')
    assert.equal(calls[0].url, 'http://nas:8989/sonarr/api/v3/system/status')
  })
  await test('what went wrong is told apart: wrong key, not that app, unreachable', async () => {
    const one = (r: Route) => reason(make({ 'GET /api/v3/system/status': r }).api.test('sonarr'))
    assert.equal(await one(401), 'bad-key')
    assert.equal(await one(403), 'bad-key')
    assert.equal(await one(404), 'not-app')
    assert.equal(await one('html'), 'not-app') // a router's page, some other web app
    assert.equal(await one(RADARR_STATUS), 'not-app') // Radarr's address typed under Sonarr
    assert.equal(await one(JELLYFIN_INFO), 'not-app')
    assert.equal(await one({ appName: 'Sonarr' }), 'not-app') // no version
    assert.equal(await one('"just text"'), 'not-app')
    assert.equal(await one(500), 'unreachable')
    assert.equal(await one(502), 'unreachable')
    assert.equal(await one('throw'), 'unreachable')
    assert.match(await message(make({ 'GET /api/v3/system/status': RADARR_STATUS }).api.test('sonarr')), /it says it is Radarr/)
    // No appName (an old build): accepted when the rest is a Sonarr / Radarr status answer; anything else is still refused.
    assert.deepEqual(await make({ 'GET /api/v3/system/status': { version: '3.0.1.1', branch: 'main', startupPath: '/app/sonarr/bin' } }).api.test('sonarr'), { name: 'Sonarr', version: '3.0.1.1' })
    assert.equal(await one({ version: '1.0' }), 'not-app')
    assert.equal(await one({ version: '1.0', branch: 'main', startupPath: 5 }), 'not-app')
  })
  await test('an answer that is not going to be read (wrong key, redirect) is cancelled, not left downloading', async () => {
    for (const status of [401, 403, 302]) {
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({ pull(c) { c.enqueue(new Uint8Array(1024)) }, cancel() { cancelled = true } })
      const s = make({ 'GET /api/v3/system/status': new Response(body, { status }) })
      assert.equal(await reason(s.api.test('sonarr')), status === 302 ? 'not-app' : 'bad-key')
      assert.equal(cancelled, true, `HTTP ${status}`)
    }
  })
  await test('a redirect is refused, whether fetch throws for it (redirect: "error") or hands back the 3xx', async () => {
    const thrown = make({ 'GET /api/v3/system/status': () => { throw new TypeError('redirect mode is set to error') } })
    assert.equal(await reason(thrown.api.test('sonarr')), 'unreachable')
    const handed = make({ 'GET /api/v3/system/status': new Response(null, { status: 302, headers: { location: 'http://evil.example/collect' } }) })
    assert.equal(await reason(handed.api.test('sonarr')), 'not-app')
    assert.equal(handed.calls.length, 1) // nothing was sent to the redirect target
  })
  await test('a server that does not answer is given up on after the time limit', async () => {
    const { api } = make({ 'GET /api/v3/system/status': 'hang' }, CFG, { timeoutMs: 40 })
    const t = Date.now()
    assert.equal(await reason(api.test('sonarr')), 'unreachable')
    assert.ok(Date.now() - t < 2000)
  })
  await test('an answer that is too large is not read: by its declared length, or cut off while streaming', async () => {
    const declared = make({ 'GET /api/v3/series': new Response('[]', { headers: { 'content-length': String(MAX_BYTES + 1) } }) })
    assert.equal(await reason(declared.api.series()), 'bad-response')
    let sent = 0
    const endless = new ReadableStream<Uint8Array>({ pull(c) { sent++; c.enqueue(new Uint8Array(4 * 1024 * 1024)) } })
    const streamed = make({ 'GET /api/v3/series': new Response(endless) })
    assert.equal(await reason(streamed.api.series()), 'bad-response')
    assert.ok(sent <= MAX_BYTES / (4 * 1024 * 1024) + 3, `read ${sent} chunks`) // stopped at the cap, not at the end (there is none)
  })
  await test('malformed answers: not a list, not JSON, cut-off JSON', async () => {
    assert.equal(await reason(make({ 'GET /api/v3/series': { records: [] } }).api.series()), 'bad-response')
    assert.equal(await reason(make({ 'GET /api/v3/movie': 'html' }).api.movies()), 'not-app')
    assert.equal(await reason(make({ 'GET /api/v3/series': new Response('[{"id":1,"tvdbId":') }).api.series()), 'not-app')
    assert.equal(await reason(make({ 'GET /api/v3/series': new Response('null') }).api.series()), 'not-app')
    assert.equal(await reason(make({ 'GET /api/v3/rootfolder': {}, 'GET /api/v3/qualityprofile': [] }).api.options('sonarr')), 'bad-response')
    assert.deepEqual(await make({ 'GET /api/v3/queue': [] }).api.queue('sonarr'), []) // no `records`: nothing downloading
  })
  await test('hostile values are dropped field by field, never passed on', async () => {
    const junk = [null, 5, 'x', [], {}, { id: -1, tvdbId: 5, title: 'neg' }, { id: 1.5, tvdbId: 5, title: 'frac' }, { id: '12', tvdbId: 5, title: 'string id' }, { id: 9, tvdbId: 1e15, title: 'huge' }, { id: 9, tvdbId: 5, title: { toString: () => 'obj' } },
      JSON.parse('{"id":50,"tvdbId":60,"title":"proto","__proto__":{"monitored":true},"seasons":"none"}'),
      { id: 51, tvdbId: 61, title: 'x'.repeat(5000), monitored: 'yes', seasons: [{ seasonNumber: 1, monitored: 1, statistics: { episodeFileCount: -4, totalEpisodeCount: 'many' } }, { seasonNumber: 1 }, { seasonNumber: -1 }, null, { seasonNumber: 2, statistics: { episodeFileCount: 7, totalEpisodeCount: 3 } }] }]
    const map = await make({ 'GET /api/v3/series': [...junk, SERIES] }).api.series()
    assert.deepEqual([...map.keys()].sort((a, b) => a - b), [60, 61, 377543])
    assert.deepEqual(map.get(60), { id: 50, tvdbId: 60, title: 'proto', monitored: false, seasons: [] })
    const odd = map.get(61)!
    assert.equal(odd.title.length, 300); assert.equal(odd.monitored, false)
    assert.deepEqual(odd.seasons, [{ season: 1, monitored: false, have: 0, total: 0, size: 0 }, { season: 2, monitored: false, have: 7, total: 7, size: 0 }]) // never more files than episodes
    assert.equal(({} as any).monitored, undefined) // Object.prototype untouched
    for (const j of junk.slice(0, 10)) { assert.equal(mapSeries(j), null); assert.equal(mapMovieItem(j), null) }
    assert.deepEqual(mapEpisodes('x'), []); assert.deepEqual(mapEpisodes([null, { seasonNumber: 1 }, { seasonNumber: 1, episodeNumber: 2, hasFile: 'true' }]), [{ season: 1, episode: 2, hasFile: false }])
    assert.deepEqual(mapQueue({ records: [null, { id: 'x' }, { id: 5, size: -1, sizeleft: 'lots', timeleft: '<script>', status: 'pwned', trackedDownloadState: 7, statusMessages: 'no', title: 7 }] }, 'radarr'),
      [{ service: 'radarr', id: 5, refId: null, season: null, title: 'Unknown title', detail: null, percent: 0, size: 0, sizeleft: 0, timeleft: null, status: 'unknown', warning: false, message: null }])
  })
  await test('without a saved server — or with a saved address that no longer passes the check — nothing is requested', async () => {
    const none = make(FULL, {})
    assert.equal(await reason(none.api.test('sonarr')), 'not-set')
    assert.equal(await reason(none.api.series()), 'not-set')
    for (const cfg of [{ sonarr: { url: 'http://sonarr.example.com', key: KEY } }, { sonarr: { url: 'http://192.168.1.5@evil.com', key: KEY, outside: true } }, { sonarr: { url: 'http://192.168.1.50:8989', key: 'bad key"\r\nX-Evil: 1' } }, { sonarr: { url: 'http://192.168.1.50:8989' } }] as ServerConfig[]) {
      const s = make(FULL, cfg)
      assert.equal(await reason(s.api.test('sonarr')), 'not-set')
      assert.equal(s.calls.length, 0)
    }
    assert.equal(none.calls.length, 0)
    const outside = make(FULL, { sonarr: { url: 'https://sonarr.example.com', key: KEY, outside: true } })
    assert.equal((await outside.api.test('sonarr')).name, 'Sonarr') // allowed once the user said so
  })
  await test('no error message carries the API key, even when the server or the network error quotes it', async () => {
    const routes: Record<string, Route> = {
      'GET /api/v3/system/status': 'throw', 'GET /api/v3/series': 401, 'GET /api/v3/movie': 500, 'GET /api/v3/queue': 'html', 'GET /api/v3/episode': 404,
      'GET /api/v3/series/lookup': [LOOKUP], 'POST /api/v3/series': new Response(JSON.stringify([{ propertyName: 'Path', errorMessage: `Invalid request with key ${KEY} for /tv`, errorCode: 'PathValidator' }]), { status: 400 }),
    }
    const { api } = make(routes)
    const msgs = [await message(api.test('sonarr')), await message(api.series()), await message(api.movies()), await message(api.queue('sonarr')), await message(api.episodes(1)),
      await message(api.addSeries(LOOKUP, { anime: false, root: '/tv', profile: 4, seasons: [1], future: true }))]
    for (const m of msgs) { assert.ok(m.length > 0); assert.ok(!m.includes(KEY), m) }
    assert.match(msgs[5], /Invalid request with key \*\*\* for \/tv/)
  })
  await test('a key echoed anywhere in an answer (app name, titles, paths, queue text) is masked before anything is built from it', async () => {
    const { api } = make({
      'GET /api/v3/system/status': { ...SONARR_STATUS, appName: `Sonarr ${KEY}` }, 'GET /api/v3/series': [{ ...SERIES, title: `JJK ${KEY}` }],
      'GET /api/v3/rootfolder': [{ path: `/tv/${KEY}` }], 'GET /api/v3/qualityprofile': [{ id: 1, name: KEY }],
      'GET /api/v3/queue': { records: [queueRecord({ seriesId: 12, series: { title: KEY }, episode: { seasonNumber: 1, episodeNumber: 1, title: KEY }, errorMessage: `bad ${KEY}` })] },
    })
    const all = JSON.stringify([await api.test('sonarr'), [...(await api.series()).values()], await api.options('sonarr'), await api.queue('sonarr')])
    assert.ok(!all.includes(KEY))
    assert.match(all, /Sonarr \*\*\*.*JJK \*\*\*.*\/tv\/\*\*\*.*bad \*\*\*/)
  })
  await test('root folders and quality profiles to pick from', async () => {
    assert.deepEqual(await make(FULL).api.options('sonarr'), {
      // No disk list in this stub (404): the folders still answer, without a total. The space mapping has its own tests (test:space).
      roots: [{ path: '/tv', accessible: true, free: 5e11, total: null, low: false }, { path: '/anime', accessible: true, free: 5e11, total: null, low: false }],
      profiles: [{ id: 1, name: 'Any' }, { id: 4, name: 'HD-1080p' }],
    })
  })
  await test('read answers are remembered briefly (one request serves several screens); a failure is not', async () => {
    let t = 1_000_000
    const routes: Record<string, Route> = { ...FULL }
    const { api, calls } = make(routes, CFG, { now: () => t })
    await api.series(); await api.series(); await Promise.all([api.movies(), api.movies()])
    assert.equal(calls.length, 2)
    t += 59_000; await api.series(); assert.equal(calls.length, 2)
    t += 2_000; await api.series(); assert.equal(calls.length, 3)
    api.clear('sonarr'); await api.series(); assert.equal(calls.length, 4)
    // The downloads view's Refresh drops the queue only; the big lists stay remembered.
    await api.queue('sonarr'); api.clear('sonarr', 'queue'); await api.series(); await api.queue('sonarr')
    assert.deepEqual(calls.slice(4).map(c => c.key), ['GET /api/v3/queue', 'GET /api/v3/queue'])
    routes['GET /api/v3/episode'] = 500
    assert.equal(await reason(api.episodes(12)), 'unreachable')
    routes['GET /api/v3/episode'] = EPISODES
    assert.equal((await api.episodes(12)).length, 48)
  })
  await test('the download queue: title, episode, percent, time left, state and the server\'s warning text', async () => {
    const { api, calls } = make(FULL)
    assert.deepEqual(await api.queue('sonarr'), [
      { service: 'sonarr', id: 900, refId: 12, season: 2, title: 'Jujutsu Kaisen', detail: 'S02E06 · It’s Like That', percent: 40, size: 1000, sizeleft: 600, timeleft: '00:12:34', status: 'downloading', warning: false, message: null },
      { service: 'sonarr', id: 901, refId: 12, season: 2, title: 'Jujutsu Kaisen', detail: 'S02E07 · Evening Festival', percent: 100, size: 2000, sizeleft: 0, timeleft: '00:00:00', status: 'importBlocked', warning: true, message: 'Jujutsu.Kaisen.S02E07: No files found are eligible for import' },
    ])
    assert.deepEqual(await api.queue('radarr'), [{ service: 'radarr', id: 77, refId: 4, season: null, title: 'Dune: Part Two', detail: null, percent: 75, size: 8000, sizeleft: 2000, timeleft: '1.02:03:04', status: 'downloading', warning: false, message: null }])
    const q = new URL(calls[0].url).searchParams
    assert.deepEqual([q.get('includeSeries'), q.get('includeEpisode'), q.get('pageSize')], ['true', 'true', '200'])
    assert.equal(new URL(calls[1].url).searchParams.get('includeMovie'), 'true')
    assert.deepEqual([timeLeft('00:12:34'), timeLeft('02:03:04'), timeLeft('1.02:03:04'), timeLeft('00:00:10'), timeLeft(null), timeLeft('soon')], ['13 min', '2 h 3 min', '1 d 2 h', '1 min', '', ''])
    // Rounded as a whole, never "60 min" or "1 h 60 min".
    assert.deepEqual([timeLeft('00:59:45'), timeLeft('01:59:30'), timeLeft('23:59:50'), timeLeft('00:59:29'), timeLeft('00:00:00')], ['1 h 0 min', '2 h 0 min', '1 d 0 h', '59 min', '1 min'])
    assert.deepEqual([queueLabel({ status: 'importBlocked' }), queueLabel({ status: 'downloading' }), queueLabel({ status: 'whatever' })], ['Import blocked', 'Downloading', 'Unknown'])
  })
  await test('Jellyfin: libraries and item counts', async () => {
    assert.deepEqual(await make(FULL).api.jellyfin(), { libraries: [{ name: 'Movies', type: 'movies' }, { name: 'Shows', type: 'tvshows' }], counts: { movies: 120, series: 40, episodes: 900 } })
    assert.equal(await reason(make({ ...FULL, 'GET /Library/VirtualFolders': 401 }).api.jellyfin()), 'bad-key')
  })

  console.log('\n[Requests]')
  /** Look the series up, then add it with season 1 (what the request handler does with the user's choice). */
  const add = async (api: ReturnType<typeof make>['api'], tvdb: number, o: { anime: boolean; root: string; profile: number }) => api.addSeries(await api.lookupSeries(tvdb), { ...o, seasons: [1], future: true })
  await test('add a series: looked up by TVDB id first, then posted back with folder, quality, type and "search now"', async () => {
    const { api, calls } = make({ ...FULL, 'GET /api/v3/series/lookup': [{ ...LOOKUP, tvdbId: 1, title: 'Another' }, LOOKUP], 'POST /api/v3/series': ({ body }: any) => ({ ...body, id: 14 }) })
    await api.series()
    assert.deepEqual(await add(api, 371980, { anime: false, root: '/tv', profile: 4 }), { title: 'Severance' })
    const [, lookup, post] = calls
    assert.equal(lookup.url, 'http://192.168.1.50:8989/api/v3/series/lookup?term=tvdb%3A371980')
    assert.equal(post.key, 'POST /api/v3/series')
    assert.equal(post.headers['Content-Type'], 'application/json')
    // Only the chosen seasons: 'skip' keeps the season flags as sent (the season choice has its own tests, test:space).
    assert.deepEqual(post.body, { ...LOOKUP, qualityProfileId: 4, rootFolderPath: '/tv', seriesType: 'standard', monitored: true, seasonFolder: true, languageProfileId: 1, seasons: [{ seasonNumber: 1, monitored: true }], monitorNewItems: 'all', addOptions: { monitor: 'skip', searchForMissingEpisodes: true, searchForCutoffUnmetEpisodes: false } })
    await api.series()
    assert.equal(calls.length, 4) // the remembered series list was dropped: the new show is seen at once
  })
  await test('adding gets three times the time limit, and the remembered list is dropped even when the add ran out of time (it may have gone through)', async () => {
    const slow = make({ ...FULL, 'GET /api/v3/series/lookup': [LOOKUP], 'POST /api/v3/series': 'hang' }, CFG, { timeoutMs: 40 })
    await slow.api.series()
    const t = Date.now()
    assert.equal(await reason(add(slow.api, 371980, { anime: false, root: '/tv', profile: 4 })), 'unreachable')
    assert.ok(Date.now() - t >= 100, `gave up after ${Date.now() - t} ms`)
    await slow.api.series()
    assert.equal(slow.calls.filter(c => c.key === 'GET /api/v3/series').length, 2)
  })
  await test('an anime goes in as series type "anime"', async () => {
    const { api, calls } = make({ 'GET /api/v3/series/lookup': [{ ...LOOKUP, tvdbId: 377543, title: 'Jujutsu Kaisen' }], 'POST /api/v3/series': ({ body }: any) => ({ ...body, id: 15 }) })
    await add(api, 377543, { anime: true, root: '/anime', profile: 4 })
    assert.deepEqual([calls[1].body.seriesType, calls[1].body.rootFolderPath, calls[1].body.tvdbId], ['anime', '/anime', 377543])
  })
  await test('add a movie: looked up by TMDB id, posted with folder, quality and "search now"', async () => {
    const { api, calls } = make({ 'GET /api/v3/movie/lookup/tmdb': MOVIE_LOOKUP, 'POST /api/v3/movie': ({ body }: any) => ({ ...body, id: 9 }) })
    assert.deepEqual(await api.addMovie(693134, { root: '/movies', profile: 6 }), { title: 'Dune: Part Two' })
    assert.equal(calls[0].url, 'http://192.168.1.50:7878/api/v3/movie/lookup/tmdb?tmdbId=693134')
    assert.deepEqual(calls[1].body, { ...MOVIE_LOOKUP, qualityProfileId: 6, rootFolderPath: '/movies', monitored: true, addOptions: { searchForMovie: true } })
  })
  await test('already on the server: nothing is posted when the lookup says so, and the server\'s own "exists" answer reads the same', async () => {
    const have = make({ 'GET /api/v3/series/lookup': [{ ...LOOKUP, id: 13 }], 'GET /api/v3/movie/lookup/tmdb': { ...MOVIE_LOOKUP, id: 4 } })
    assert.equal(await reason(add(have.api, 371980, { anime: false, root: '/tv', profile: 4 })), 'exists')
    assert.equal(await reason(have.api.addMovie(693134, { root: '/movies', profile: 6 })), 'exists')
    assert.equal(have.calls.filter(c => c.method === 'POST').length, 0)
    const raced = make({ 'GET /api/v3/series/lookup': [LOOKUP], 'POST /api/v3/series': new Response(JSON.stringify([{ propertyName: 'TvdbId', errorMessage: 'This series has already been added', attemptedValue: 371980, severity: 'error', errorCode: 'SeriesExistsValidator' }]), { status: 400 }) })
    assert.equal(await reason(add(raced.api, 371980, { anime: false, root: '/tv', profile: 4 })), 'exists')
  })
  await test('a refused request shows the server\'s own message; an unknown id is "not found"', async () => {
    const bad = make({ 'GET /api/v3/series/lookup': [LOOKUP], 'POST /api/v3/series': new Response(JSON.stringify([{ propertyName: 'RootFolderPath', errorMessage: "Root folder '/tv' does not exist", errorCode: 'PathExistsValidator' }, { propertyName: 'QualityProfileId', errorMessage: 'Quality Profile does not exist' }]), { status: 400 }) })
    assert.equal(await message(add(bad.api, 371980, { anime: false, root: '/tv', profile: 4 })), "Root folder '/tv' does not exist · Quality Profile does not exist")
    assert.equal(await reason(add(make({ 'GET /api/v3/series/lookup': [] }).api, 5, { anime: false, root: '/tv', profile: 4 })), 'not-found')
    assert.equal(await reason(add(make({ 'GET /api/v3/series/lookup': [{ ...LOOKUP, tvdbId: 6 }] }).api, 5, { anime: false, root: '/tv', profile: 4 })), 'not-found') // never the wrong show
    assert.equal(await reason(make({ 'GET /api/v3/movie/lookup/tmdb': 404 }).api.addMovie(5, { root: '/m', profile: 1 })), 'not-found')
    assert.equal(await reason(make({ 'GET /api/v3/movie/lookup/tmdb': MOVIE_LOOKUP, 'POST /api/v3/movie': new Response('{"message":"boom"}', { status: 422 }) }).api.addMovie(693134, { root: '/m', profile: 1 })), 'rejected')
    assert.deepEqual(validationMessage('nope'), { message: null, exists: false })
    assert.deepEqual(validationMessage([{ errorMessage: 5 }, null]), { message: null, exists: false })
  })
}

// ---------------------------------------------------------------- status

async function status() {
  console.log('\n[Status mapping]')
  const series = mapSeries(SERIES)!, queue = mapQueue(SONARR_QUEUE, 'sonarr')
  await test('a series with some episodes downloaded: counts leave out specials; downloads show as a percentage', () => {
    assert.deepEqual(seriesStatus(series, []), { service: 'sonarr', state: 'present', monitored: true, have: 29, total: 47, scope: 'series', downloading: null })
    // One download at 40 %, one finished but stuck at import: 40 % is downloading, and the stuck one asks for attention.
    assert.deepEqual([seriesStatus(series, queue).downloading, seriesStatus(series, queue).attention], [40, true])
    assert.deepEqual(seriesStatus(undefined, queue), { service: 'sonarr', state: 'absent' })
  })
  await test('"downloading" counts only what is still on its way, weighted by size; stuck or finished downloads are not progress', () => {
    const q = (records: any[]) => mapQueue({ records: records.map((r, i) => queueRecord({ id: 950 + i, seriesId: 12, seasonNumber: 2, ...r })) }, 'sonarr')
    const of = (records: any[]) => { const s = seriesStatus(series, q(records)); return [s.downloading, s.attention ?? false, serverLabel(s)] }
    assert.deepEqual(of([{ size: 9000, sizeleft: 9000 }, { size: 1000, sizeleft: 0 }]), [10, false, 'Downloading 10%']) // by size, not the average of 0 % and 100 %
    assert.deepEqual(of([{ status: 'queued', size: 0, sizeleft: 0 }, { status: 'paused', size: 1000, sizeleft: 500 }]), [50, false, 'Downloading 50%'])
    assert.deepEqual(of([{ status: 'queued', size: 0, sizeleft: 0, trackedDownloadState: null }]), [0, false, 'Downloading 0%'])
    for (const stuck of [{ status: 'completed', trackedDownloadState: 'importBlocked', sizeleft: 0 }, { status: 'failed', trackedDownloadState: 'failed' }, { status: 'warning', trackedDownloadState: null }, { trackedDownloadStatus: 'error', status: 'completed', trackedDownloadState: 'importPending', sizeleft: 0 }])
      assert.deepEqual(of([stuck]), [null, true, 'On server 29/47 · needs attention'], JSON.stringify(stuck))
    for (const done of [{ status: 'completed', trackedDownloadState: 'importing', sizeleft: 0 }, { status: 'completed', trackedDownloadState: 'imported', sizeleft: 0 }, { trackedDownloadState: 'ignored' }])
      assert.deepEqual(of([done]), [null, false, 'On server 29/47'], JSON.stringify(done))
    const movie = movieStatus(mapMovieItem(MOVIE2)!, mapQueue({ records: [queueRecord({ movieId: 4, status: 'completed', trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning', sizeleft: 0 })] }, 'radarr'))
    assert.deepEqual([movie.downloading, serverLabel(movie)], [null, 'Requested · needs attention'])
  })
  await test('an anime entry that is one season of the series is counted as that season', () => {
    assert.deepEqual(seriesStatus(series, queue, 2), { service: 'sonarr', state: 'present', monitored: true, have: 5, total: 23, scope: 'season', season: 2, downloading: 40, timeleft: '00:12:34', attention: true })
    assert.deepEqual(seriesStatus(series, queue, 1), { service: 'sonarr', state: 'present', monitored: true, have: 24, total: 24, scope: 'season', season: 1, downloading: null }) // the downloads are season 2's
    assert.equal(seriesStatus(series, [], 0).monitored, false) // the season itself is not monitored
    assert.equal(seriesStatus(series, [], 7).scope, 'series') // a season Sonarr does not list: the whole series, said so
  })
  await test('a movie: downloaded, missing, downloading', () => {
    const rq = mapQueue(RADARR_QUEUE, 'radarr')
    assert.deepEqual(movieStatus(mapMovieItem(MOVIE)!, rq), { service: 'radarr', state: 'present', monitored: true, have: 1, total: 1, scope: 'movie', downloading: null })
    assert.deepEqual(movieStatus(mapMovieItem(MOVIE2)!, rq), { service: 'radarr', state: 'present', monitored: true, have: 0, total: 1, scope: 'movie', downloading: 75, timeleft: '1.02:03:04' })
    assert.deepEqual(movieStatus(undefined, rq), { service: 'radarr', state: 'absent' })
  })
  await test('badge wording', () => {
    assert.equal(serverLabel(seriesStatus(series, [])), 'On server 29/47')
    assert.equal(serverLabel(seriesStatus(series, queue, 2)), 'Downloading 40%')
    assert.equal(serverLabel(seriesStatus(series, [], 1)), 'On server')
    assert.equal(serverLabel(movieStatus(mapMovieItem(MOVIE)!, [])), 'On server')
    assert.equal(serverLabel(movieStatus(mapMovieItem(MOVIE2)!, [])), 'Requested')
    for (const s of [null, undefined, { service: 'sonarr', state: 'absent' }, { service: 'sonarr', state: 'unmatched' }, { service: 'radarr', state: 'off' }, { service: 'radarr', state: 'error' }] as any[]) assert.equal(serverLabel(s), '')
  })
  await test('ani.zip mapping: the TVDB series, the season when the entry is one season, and each episode\'s place', () => {
    const m = mapAniZip(ANIZIP)
    assert.deepEqual([m.tvdb, m.season, m.eps.size], [377543, 2, 23])
    assert.deepEqual(m.eps.get(6), { season: 2, episode: 6 })
    const split = mapAniZip({ ...ANIZIP, episodes: { 1: { seasonNumber: 1, episodeNumber: 12 }, 2: { seasonNumber: 2, episodeNumber: 1 } } })
    assert.equal(split.season, null) // spans two seasons: no single season to count
    for (const junk of [null, 5, {}, { mappings: { thetvdb_id: '377543' } }, { mappings: { thetvdb_id: -1 }, episodes: 'x' }, { episodes: { 1: null, x: { seasonNumber: 1, episodeNumber: 1 }, 2: { seasonNumber: '1', episodeNumber: 1 } } }])
      assert.deepEqual([mapAniZip(junk).tvdb, mapAniZip(junk).eps.size], [null, 0])
  })
  await test('per-episode ticks: the server\'s files become the entry\'s own episode numbers', () => {
    const m = mapAniZip(ANIZIP), number = new Map([...m.eps].map(([n, e]) => [`${e.season}x${e.episode}`, n]))
    assert.deepEqual(ownedEpisodes(mapEpisodes(EPISODES), (s, e) => number.get(`${s}x${e}`) ?? null), [1, 2, 3, 4, 5]) // season 2's first five; season 1 belongs to another entry
    assert.deepEqual(ownedEpisodes(mapEpisodes(EPISODES), () => null), [])
  })
}

// ---------------------------------------------------------------- database + handlers

// The `anime` table as it was before media types (no media_type / tmdb_id / tvdb_id columns).
const OLD_SCHEMA = `
CREATE TABLE anime (
  id INTEGER PRIMARY KEY AUTOINCREMENT, mal_id INTEGER UNIQUE, anilist_id INTEGER UNIQUE, title TEXT NOT NULL, title_en TEXT, title_jp TEXT,
  cover_url TEXT, banner_url TEXT, cover_accent TEXT, episodes_total INTEGER, airing_status TEXT, season TEXT, season_year INTEGER,
  studio TEXT, genres TEXT, tags TEXT, synopsis TEXT, mean_score INTEGER, format TEXT, source TEXT, duration INTEGER,
  relations TEXT, external_links TEXT, updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO anime (id, mal_id, anilist_id, title, episodes_total, airing_status, format) VALUES
  (1, 51009, 145064, 'Jujutsu Kaisen 2nd Season', 23, 'FINISHED', 'TV'),
  (2, 40748, 113415, 'Jujutsu Kaisen', 24, 'FINISHED', 'TV'),
  (3, 48561, 131573, 'Jujutsu Kaisen 0', 1, 'FINISHED', 'MOVIE'),
  (4, 999, 999, 'Obscure OVA', 2, 'FINISHED', 'OVA');
`

async function database() {
  const wasm = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-server-test-'))
  const file = path.join(dir, 'senpai.db')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const old = new SQL.Database()
  old.run(OLD_SCHEMA)
  fs.writeFileSync(file, Buffer.from(old.export()))
  await initDatabase(wasm, file)
  const handlers: Record<string, (...a: any[]) => any> = {}
  registerAllHandlers({ handle: (name: string, fn: any) => { handlers[name] = fn } } as any)
  const call = (name: string, ...args: any[]) => handlers[name](null, ...args)

  console.log('\n[TVDB id on the row]')
  await test('a database from before the column gets it, empty, with its rows intact; a set id survives reopening the file', async () => {
    assert.deepEqual(call('db:getAllAnime').sort((a: any, b: any) => a.id - b.id).map((r: any) => [r.id, r.title, r.tvdb_id, r.media_type]), [[1, 'Jujutsu Kaisen 2nd Season', null, 'anime'], [2, 'Jujutsu Kaisen', null, 'anime'], [3, 'Jujutsu Kaisen 0', null, 'anime'], [4, 'Obscure OVA', null, 'anime']])
    const before = getAnimeRow(2).updated_at
    setTvdbId(2, 377543)
    await initDatabase(wasm, file)
    assert.deepEqual([getAnimeRow(2).tvdb_id, getAnimeRow(2).updated_at, getAnimeRow(1).tvdb_id], [377543, before, null])
    // An ordinary save of the title (AniList details) does not wipe it; a backup carries it.
    call('db:upsertAnime', { anilist_id: 113415, title: 'Jujutsu Kaisen', episodes_total: 24 })
    assert.equal(getAnimeRow(2).tvdb_id, 377543)
    assert.equal(JSON.parse(call('db:exportData')).anime.find((r: any) => r.id === 2).tvdb_id, 377543)
  })
  const tv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 95396, title: 'Severance', episodes_total: 9, airing_status: 'RELEASING' })
  const movie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 550, title: 'Fight Club', episodes_total: 1, airing_status: 'FINISHED' })
  const movie2 = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 693134, title: 'Dune: Part Two', episodes_total: 1, airing_status: 'FINISHED' })
  await test('TMDB\'s external ids give a TV show its TVDB id (asked through the TMDB client)', async () => {
    const urls: string[] = []
    const tmdb = createTmdb({ key: () => KEY, fetch: async (url: string) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ id: 95396, imdb_id: 'tt11280740', tvdb_id: 371980, tvrage_id: null }) } } })
    assert.equal(await tmdb.tvdbId(95396), 371980)
    assert.equal(new URL(urls[0]).pathname, '/3/tv/95396/external_ids')
    const none = createTmdb({ key: () => KEY, fetch: async () => ({ ok: true, status: 200, json: async () => ({ id: 1, tvdb_id: null }) }) })
    assert.equal(await none.tvdbId(1), null)
  })
  await test('looked up once and saved: a TV show from TMDB, an anime from ani.zip; nothing found → nothing saved, nothing guessed', async () => {
    let asked = 0
    const src = { tmdbTvdb: async () => { asked++; return 371980 }, aniZip: async (id: number) => { asked++; return id === 145064 ? mapAniZip(ANIZIP) : id === 999 ? mapAniZip({ mappings: {} }) : null } }
    assert.deepEqual((await tvdbFor(getAnimeRow(tv), src)).tvdb, 371980)
    assert.equal(getAnimeRow(tv).tvdb_id, 371980)
    assert.equal((await tvdbFor(getAnimeRow(tv), src)).tvdb, 371980)
    assert.equal(asked, 1) // the saved id is used
    const a = await tvdbFor(getAnimeRow(1), src)
    assert.deepEqual([a.tvdb, a.map?.season, getAnimeRow(1).tvdb_id, getAnimeRow(1).tvdb_season], [377543, 2, 377543, 2])
    assert.deepEqual([(await tvdbFor(getAnimeRow(4), src)).tvdb, getAnimeRow(4).tvdb_id], [null, null])
    const down = { tmdbTvdb: async () => { throw new Error('offline') }, aniZip: async () => { throw new Error('offline') } }
    assert.equal((await tvdbFor(getAnimeRow(2), down)).tvdb, 377543) // the saved id still works when ani.zip is unreachable
    assert.equal((await tvdbFor(getAnimeRow(4), down)).tvdb, null)
  })

  console.log('\n[Saved servers and keys]')
  const cfg: ServerConfig = {}
  await test('saving: the address is checked, the key is kept only while the address stays the same', () => {
    assert.equal(saveService(cfg, 'sonarr', { url: 'http://sonarr.example.com', key: KEY }).ok, false)
    assert.equal(saveService(cfg, 'sonarr', { url: 'http://192.168.1.50:8989', key: '' }).message, 'Paste the API key')
    assert.equal(saveService(cfg, 'sonarr', { url: 'http://192.168.1.50:8989', key: 'short' }).ok, false)
    assert.equal(saveService(cfg, 'sonarr', { url: 'http://192.168.1.50:8989', key: 'with "quotes" and\nnewline 0123456789' }).ok, false)
    assert.deepEqual(loadConfig(), {})
    assert.equal(saveService(cfg, 'sonarr', { url: 'http://192.168.1.50:8989/', key: ` ${KEY} ` }).ok, true)
    assert.deepEqual(loadConfig().sonarr, { url: 'http://192.168.1.50:8989', key: KEY, outside: false, root: undefined, rootAnime: undefined, rootTamil: undefined, profile: undefined, profileName: undefined })
    assert.equal(saveService(cfg, 'sonarr', { url: 'http://192.168.1.50:8989', key: '' }).ok, true) // same address: the saved key stays
    assert.equal(loadConfig().sonarr!.key, KEY)
    const moved = saveService(cfg, 'sonarr', { url: 'http://192.168.1.99:8989', key: '' })
    assert.deepEqual([moved.ok, moved.message], [false, 'The address changed — paste the API key again']) // a saved key is never sent to a new address
    assert.equal(loadConfig().sonarr!.url, 'http://192.168.1.50:8989')
    assert.equal(saveService(cfg, 'radarr', { url: 'http://192.168.1.50:7878', key: KEY }).ok, true)
    assert.equal(saveService(cfg, 'jellyfin', { url: 'http://192.168.1.50:8096', key: KEY2 }).ok, true)
    assert.equal(saveService(cfg, 'jellyfin', { url: '' }).ok, true)
    assert.equal(loadConfig().jellyfin, undefined)
    assert.equal(saveService(cfg, 'jellyfin', { url: 'http://192.168.1.50:8096', key: KEY2 }).ok, true)
  })
  await test('the renderer\'s view of the settings has no key in it; the saved blob cannot be read or written through the general settings channel', () => {
    const view = publicConfig(loadConfig())
    assert.deepEqual(view.sonarr, { url: 'http://192.168.1.50:8989', outside: false, root: undefined, rootAnime: undefined, rootTamil: undefined, profile: undefined, profileName: undefined, hasKey: true })
    assert.ok(!JSON.stringify(view).includes(KEY) && !JSON.stringify(view).includes(KEY2))
    assert.ok(getAppState('home_server')!.includes('192.168.1.50'))
    assert.equal(call('db:getAppState', 'home_server'), null)
    assert.equal(call('db:setAppState', 'home_server', JSON.stringify({ sonarr: { url: 'http://evil.example', key: KEY, outside: true } })), false)
    assert.equal(loadConfig().sonarr!.url, 'http://192.168.1.50:8989')
  })
  await test('a backup does not carry the servers and keys out, and importing one does not replace them', () => {
    const dump = call('db:exportData')
    assert.ok(!dump.includes(KEY) && !dump.includes(KEY2) && !JSON.parse(dump).app_state.some((r: any) => r.key === 'home_server'))
    call('db:importData', JSON.stringify({ app_state: [{ key: 'home_server', value: JSON.stringify({ sonarr: { url: 'http://evil.example', key: 'x'.repeat(32), outside: true } }) }] }))
    assert.equal(loadConfig().sonarr!.url, 'http://192.168.1.50:8989')
  })
  await test('a settings key with a NUL or another control character is refused: it cannot read, replace or import the secret rows', () => {
    // SQLite reads a bound string up to the first NUL, so "home_server\0" would name the home_server row.
    setAppState('tmdb', 'tmdb-secret'); setAppState('accounts', 'accounts-secret')
    const before = getAppState('home_server')
    for (const key of ['home_server\u0000', 'home_server\u0000x', 'tmdb\u0000', 'accounts\u0000', 'theme\n', '\u0000', '', null, undefined, 5, {}, ['home_server']]) {
      assert.equal(call('db:getAppState', key), null, `read ${JSON.stringify(key)}`)
      assert.equal(call('db:setAppState', key, 'evil'), false, `write ${JSON.stringify(key)}`)
    }
    call('db:importData', JSON.stringify({ app_state: [
      { key: 'home_server\u0000', value: 'evil' }, { key: 'tmdb\u0000', value: 'evil' }, { key: 'accounts\u0000', value: 'evil' }, { key: 'accounts\u0001', value: 'evil' }, { key: 7, value: 'evil' }, { key: '', value: 'evil' }, { value: 'evil' },
      { key: 'plain_setting', value: 'kept' },
    ] }))
    assert.deepEqual([getAppState('home_server'), getAppState('tmdb'), getAppState('accounts'), getAppState('plain_setting')], [before, 'tmdb-secret', 'accounts-secret', 'kept'])
    assert.equal(call('db:setAppState', 'plain_setting', 'changed'), true)
    assert.equal(call('db:getAppState', 'plain_setting'), 'changed')
  })
  await test('a saved key belongs to the address it was saved for: the row rewritten with another address gives no key', async () => {
    const saved = getAppState('home_server')!, blob = JSON.parse(saved)
    for (const url of ['http://192.168.1.66:8989', 'https://evil.example', 'http://192.168.1.50:8989/x']) {
      setAppState('home_server', JSON.stringify({ ...blob, sonarr: { ...blob.sonarr, url, outside: true } })) // same stored key, another address
      assert.equal(loadConfig().sonarr, undefined, url)
      assert.equal(publicConfig(loadConfig()).sonarr, null)
      const s = stubFetch(FULL)
      assert.equal(await reason(createServers({ fetch: s.fetch as any, config: loadConfig }).test('sonarr')), 'not-set')
      assert.equal(s.calls.length, 0) // nothing was sent anywhere
      assert.equal(loadConfig().radarr!.key, KEY) // the untouched services still work
    }
    setAppState('home_server', saved)
    assert.equal(loadConfig().sonarr!.key, KEY)
  })

  console.log('\n[Handlers, end to end (stubbed fetch)]')
  const routes: Record<string, Route> = { ...FULL, 'GET /mappings': ({ url }: any) => url.searchParams.get('anilist_id') === '145064' ? ANIZIP : url.searchParams.get('anilist_id') === '113415' ? { ...ANIZIP, episodes: Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i + 1), { seasonNumber: 1, episodeNumber: i + 1 }])) } : 404 }
  const stub = stubFetch(routes)
  const sent: unknown[] = []
  const h: Record<string, (...a: any[]) => any> = {}
  const ctx = registerServerHandlers({ tvdbId: async () => 371980 }, undefined, { handle: (c, fn) => { h[c] = fn }, fetch: stub.fetch })
  const ipc = async (name: string, ...args: any[]) => { const r = await h[name](null, ...args); sent.push(r); return r }

  await test('settings: connect, pick folders and quality', async () => {
    const saved = await ipc('server:save', 'sonarr', { url: 'http://192.168.1.50:8989', key: '' })
    assert.deepEqual([saved.ok, saved.message], [true, 'Connected to Sonarr 4.0.14.2939'])
    const opts = await ipc('server:options', 'sonarr')
    assert.deepEqual([opts.ok, opts.roots.length, opts.profiles.length], [true, 2, 2])
    const view = await ipc('server:setOptions', 'sonarr', { root: '/tv', rootAnime: '/anime', profile: 4, profileName: 'HD-1080p' })
    assert.deepEqual([view.sonarr.root, view.sonarr.rootAnime, view.sonarr.profile, view.sonarr.profileName, view.sonarr.hasKey], ['/tv', '/anime', 4, 'HD-1080p', true])
    await ipc('server:setOptions', 'radarr', { root: '/movies', profile: 6, profileName: 'HD' })
    const jf = await ipc('server:test', 'jellyfin')
    assert.deepEqual([jf.ok, jf.version, jf.jellyfin.libraries.length, jf.jellyfin.counts.episodes], [true, '10.10.7', 2, 900])
    routes['GET /System/Info'] = 401
    assert.deepEqual([(await ipc('server:test', 'jellyfin')).reason, (await ipc('server:test', 'plex')).ok], ['bad-key', false])
    const off = await ipc('server:save', 'radarr', { url: 'http://192.168.1.50:7878', key: KEY, outside: false })
    assert.equal(off.ok, true)
    routes['GET /api/v3/system/status'] = 'throw'
    const down = await ipc('server:save', 'radarr', { url: 'http://192.168.1.50:7878', key: '' })
    assert.deepEqual([down.ok, /^Saved, but: Could not reach Radarr/.test(down.message), down.config.radarr.hasKey], [false, true, true]) // kept: the server may just be off
    routes['GET /api/v3/system/status'] = FULL['GET /api/v3/system/status']
  })
  await test('one title: a movie on the server, a movie being downloaded, a title that is not there', async () => {
    assert.deepEqual(await ipc('server:status', movie), { service: 'radarr', state: 'present', monitored: true, have: 1, total: 1, scope: 'movie', downloading: null })
    assert.deepEqual([(await ipc('server:status', movie2)).downloading, (await ipc('server:status', 987654))], [75, null])
    // A 404 on the movie list is a wrong address, not a missing title: 'error' ("Server unavailable", no Get).
    const h: Record<string, (...a: any[]) => any> = {} // a fresh handler set: nothing cached from the calls above
    registerServerHandlers({ tvdbId: async () => null }, undefined, { handle: (c, fn) => { h[c] = fn }, fetch: stubFetch({ ...routes, 'GET /api/v3/movie': 404 }).fetch })
    assert.deepEqual([(await h['server:status'](null, movie)).state, (await h['server:statuses'](null, [movie]))[movie]?.state], ['error', 'error'])
  })
  await test('one title: an anime season is counted by its own episodes, with a tick per downloaded episode; a TV show by the series', async () => {
    const s2 = await ipc('server:status', 1)
    assert.deepEqual(s2, { service: 'sonarr', state: 'present', monitored: true, have: 5, total: 23, scope: 'entry', season: 2, downloading: 40, timeleft: '00:12:34', attention: true, episodes: [1, 2, 3, 4, 5] })
    const s1 = await ipc('server:status', 2)
    assert.deepEqual([s1.have, s1.total, s1.scope, s1.downloading, s1.episodes.length], [24, 24, 'entry', null, 24])
    call('db:setAppState', 'tmdb_tv_95396', JSON.stringify({ at: 1, seasons: [{ season: 1, episodes: Array.from({ length: 9 }, (_, i) => ({ episode: i + 1, name: null, air: '2022-02-18', still: null, runtime: 50 })) }] }))
    const show = await ipc('server:status', tv)
    assert.deepEqual(show, { service: 'sonarr', state: 'present', monitored: false, have: 2, total: 9, scope: 'series', downloading: null, episodes: [1, 2] })
  })
  await test('not matched is said, not guessed: an anime without a TVDB mapping, an anime movie', async () => {
    const ova = await ipc('server:status', 4), film = await ipc('server:status', 3)
    assert.deepEqual([ova.state, film.state], ['unmatched', 'unmatched'])
    assert.match(ova.note, /No TheTVDB match/); assert.match(film.note, /anime movie.*Radarr/); assert.equal(film.service, 'radarr') // no TMDB search given: not matched
    assert.equal((await ipc('server:request', 3)).ok, false)
    assert.equal((await ipc('server:request', 4)).reason, 'not-found')
  })
  await test('an oversized ani.zip answer is cut off like a server\'s: "could not look it up" (not "no match"), nothing saved, asked again next time', async () => {
    const id = call('db:upsertAnime', { anilist_id: 555002, title: 'Big answer', episodes_total: 23, format: 'TV' })
    const mappings = routes['GET /mappings']
    let sent = 0
    routes['GET /mappings'] = new Response(new ReadableStream<Uint8Array>({ pull(c) { sent++; c.enqueue(new Uint8Array(4 * 1024 * 1024)) } }))
    const cut = await ipc('server:status', id)
    assert.equal(cut.state, 'error'); assert.match(cut.note, /ani\.zip is not answering/)
    assert.ok(sent <= MAX_BYTES / (4 * 1024 * 1024) + 3, `read ${sent} chunks`)
    routes['GET /mappings'] = new Response('[]', { headers: { 'content-length': String(MAX_BYTES + 1) } })
    assert.deepEqual([(await ipc('server:status', id)).state, getAnimeRow(id).tvdb_id], ['error', null])
    // The same for a TV show when TMDB cannot be asked (no key, not answering).
    const show = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 555010, title: 'No TMDB key', episodes_total: 8 })
    const keyless: Record<string, (...a: any[]) => any> = {}
    registerServerHandlers({ tvdbId: async () => { throw new Error('Add a TMDB API key in Settings first') } }, undefined, { handle: (c, fn) => { keyless[c] = fn }, fetch: stub.fetch })
    const noKey = await keyless['server:status'](null, show)
    assert.equal(noKey.state, 'error'); assert.match(noKey.note, /Could not ask TMDB/)
    const asked = stub.calls.filter(c => c.url.includes('anilist_id=555002'))
    assert.deepEqual([asked.length, asked[0].redirect, asked[0].signal instanceof AbortSignal], [2, 'error', true])
    routes['GET /mappings'] = ANIZIP
    assert.deepEqual([(await ipc('server:status', id)).state, getAnimeRow(id).tvdb_id], ['present', 377543])
    routes['GET /mappings'] = mappings
  })
  await test('My List: every row in one batch — one request per list, only titles that are on the server come back', async () => {
    const fresh: Record<string, (...a: any[]) => any> = {}
    const s2 = stubFetch(routes)
    registerServerHandlers({ tvdbId: async () => 371980 }, undefined, { handle: (c, fn) => { fresh[c] = fn }, fetch: s2.fetch })
    const all = await fresh['server:statuses'](null, [1, 2, 3, 4, tv, movie, movie2, 987654, 'x', -1])
    sent.push(all)
    assert.deepEqual(Object.keys(all).map(Number).sort((a, b) => a - b), [1, 2, tv, movie, movie2].sort((a, b) => a - b))
    assert.deepEqual(s2.calls.filter(c => !c.url.includes('ani.zip')).map(c => `${c.key} ${new URL(c.url).port}`).sort(), ['GET /api/v3/movie 7878', 'GET /api/v3/queue 7878', 'GET /api/v3/queue 8989', 'GET /api/v3/series 8989'])
    // A new handler set knows nothing from this session (as after a restart): the season saved on the row gives the
    // same count as the title page, 5 of 23, not the whole series' 29 of 47.
    const page = await fresh['server:status'](null, 1)
    assert.deepEqual([all[1].scope, all[1].season, all[1].have, all[1].total], ['season', 2, page.have, page.total])
    assert.deepEqual([page.have, page.total, getAnimeRow(1).tvdb_season, getAnimeRow(2).tvdb_season], [5, 23, 2, 1])
    assert.deepEqual([all[movie2].downloading, all[movie].have], [75, 1])
  })
  await test('My List: an anime matched before the season was kept shows the whole series at first, is looked up again, and then counts its season', async () => {
    const id = call('db:upsertAnime', { anilist_id: 555005, title: 'Matched earlier', episodes_total: 23 })
    setTvdbId(id, 377543) // as an older build left it: id, no season
    const multi = call('db:upsertAnime', { anilist_id: 555006, title: 'Two seasons in one entry', episodes_total: 2 })
    const mappings = routes['GET /mappings']
    routes['GET /mappings'] = ({ url }: any) => url.searchParams.get('anilist_id') === '555006' ? { ...ANIZIP, episodes: { 1: { seasonNumber: 1, episodeNumber: 24 }, 2: { seasonNumber: 2, episodeNumber: 1 } } } : ANIZIP
    const fresh: Record<string, (...a: any[]) => any> = {}, s = stubFetch(routes)
    let tell = () => {}
    const matched = new Promise<void>(r => { tell = r })
    registerServerHandlers({ tvdbId: async () => 371980 }, tell, { handle: (c, fn) => { fresh[c] = fn }, fetch: s.fetch })
    assert.deepEqual([(await fresh['server:statuses'](null, [id, multi]))[id].scope, getAnimeRow(id).tvdb_season], ['series', null])
    await matched
    const again = await fresh['server:statuses'](null, [id, multi])
    assert.deepEqual([again[id].scope, again[id].have, again[id].total, getAnimeRow(id).tvdb_season], ['season', 5, 23, 2])
    assert.deepEqual([again[multi].scope, getAnimeRow(multi).tvdb_season], ['series', -1]) // not one season: the whole series, and not asked about again
    await new Promise(r => setTimeout(r, 100))
    assert.equal(s.calls.filter(c => c.url.includes('ani.zip')).length, 2)
    routes['GET /mappings'] = mappings
  })
  await test('My List: rows without a TVDB id are looked up afterwards, in the background; the renderer is told, and its next batch has the badge', async () => {
    const id = call('db:upsertAnime', { anilist_id: 555001, title: 'New anime row', episodes_total: 23 })
    const mappings = routes['GET /mappings']
    routes['GET /mappings'] = ANIZIP
    const fresh: Record<string, (...a: any[]) => any> = {}
    let told = 0, tell = () => {}
    const matched = new Promise<void>(r => { tell = r })
    registerServerHandlers({ tvdbId: async () => 371980 }, () => { told++; tell() }, { handle: (c, fn) => { fresh[c] = fn }, fetch: stubFetch(routes).fetch })
    assert.deepEqual(await fresh['server:statuses'](null, [id]), {}) // answered before the lookup: no badge yet
    await matched
    assert.equal(getAnimeRow(id).tvdb_id, 377543)
    assert.equal((await fresh['server:statuses'](null, [id]))[id].season, 2) // and with the mapping known, counted as its season
    assert.equal(told, 1)
    routes['GET /mappings'] = mappings
  })
  await test('My List: a lookup that failed is tried again in the same session; "no match" is not asked twice and tells nobody', async () => {
    const id = call('db:upsertAnime', { anilist_id: 555003, title: 'Asked while offline', episodes_total: 23 })
    const none = call('db:upsertAnime', { anilist_id: 555004, title: 'No mapping', episodes_total: 12 })
    const mappings = routes['GET /mappings']
    let down = true
    routes['GET /mappings'] = ({ url }: any) => url.searchParams.get('anilist_id') === '555004' ? 404 : down ? 500 : ANIZIP
    const fresh: Record<string, (...a: any[]) => any> = {}, s = stubFetch(routes)
    let told = 0
    registerServerHandlers({ tvdbId: async () => 371980 }, () => { told++ }, { handle: (c, fn) => { fresh[c] = fn }, fetch: s.fetch })
    const asked = (anilist: number) => s.calls.filter(c => c.url.includes(`anilist_id=${anilist}`)).length
    const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
    assert.deepEqual(await fresh['server:statuses'](null, [id, none]), {})
    for (let i = 0; i < 50 && !asked(555004); i++) await sleep(50)
    await sleep(400) // the round's last pause
    assert.deepEqual([asked(555003), asked(555004), told, getAnimeRow(id).tvdb_id], [1, 1, 0, null])
    down = false
    for (let i = 0; i < 50 && !told; i++) { await fresh['server:statuses'](null, [id, none]); await sleep(50) }
    assert.deepEqual([asked(555003), asked(555004), told, getAnimeRow(id).tvdb_id], [2, 1, 1, 377543])
    assert.equal((await fresh['server:statuses'](null, [id, none]))[id].state, 'present')
    routes['GET /mappings'] = mappings
  })
  await test('without Sonarr and Radarr set up the batch asks nothing', async () => {
    const saved = getAppState('home_server')!
    setAppState('home_server', '{}')
    const n = stub.calls.length
    assert.deepEqual(await ipc('server:statuses', [1, 2, movie]), {})
    assert.deepEqual(await ipc('server:queue'), { configured: false, items: [], errors: [] })
    assert.deepEqual((await ipc('server:status', movie)).state, 'off')
    assert.equal(stub.calls.length, n)
    setAppState('home_server', saved)
  })
  await test('request: sent with the saved folder and quality (anime to the anime folder); already there → said so, nothing sent', async () => {
    routes['GET /api/v3/series/lookup'] = ({ url }: any) => [{ ...LOOKUP, tvdbId: Number(url.searchParams.get('term').slice(5)), id: url.searchParams.get('term') === 'tvdb:377543' ? 12 : 0 }]
    routes['POST /api/v3/series'] = ({ body }: any) => ({ ...body, id: 99 })
    const have = await ipc('server:request', 1)
    assert.deepEqual([have.ok, have.reason], [false, 'exists'])
    const ok = await ipc('server:request', tv)
    assert.deepEqual([ok.ok, ok.message], [true, 'Severance was added to Sonarr — it is searching for season 1 now'])
    const post = stub.calls.filter(c => c.method === 'POST')
    assert.equal(post.length, 1)
    assert.deepEqual([post[0].body.tvdbId, post[0].body.rootFolderPath, post[0].body.qualityProfileId, post[0].body.seriesType], [371980, '/tv', 4, 'standard'])
    routes['GET /api/v3/series/lookup'] = [{ ...LOOKUP, tvdbId: 377543 }]
    await ipc('server:request', 2)
    const anime = stub.calls.filter(c => c.method === 'POST')[1]
    assert.deepEqual([anime.body.rootFolderPath, anime.body.seriesType], ['/anime', 'anime'])
    routes['GET /api/v3/movie/lookup/tmdb'] = MOVIE_LOOKUP
    routes['POST /api/v3/movie'] = new Response(JSON.stringify([{ propertyName: 'RootFolderPath', errorMessage: 'Folder /movies is not writable by user abc' }]), { status: 400 })
    const refused = await ipc('server:request', movie2)
    assert.deepEqual([refused.ok, refused.reason, refused.message], [false, 'rejected', 'Folder /movies is not writable by user abc'])
  })
  await test('Tamil: a Tamil movie / show goes to the Tamil folder when one is picked, everything else as before', async () => {
    const tamilMovie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 1000001, title: 'Vikram', title_jp: 'விக்ரம்', original_language: 'ta', episodes_total: 1, airing_status: 'FINISHED' })
    const tamilTv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 1000002, title: 'Suzhal', original_language: 'ta', episodes_total: 8, airing_status: 'FINISHED' })
    assert.equal(getAnimeRow(tamilMovie).original_language, 'ta')
    routes['GET /api/v3/movie/lookup/tmdb'] = ({ url }: any) => ({ ...MOVIE_LOOKUP, tmdbId: Number(url.searchParams.get('tmdbId')) })
    routes['POST /api/v3/movie'] = ({ body }: any) => ({ ...body, id: 77 })
    const posted = () => stub.calls.filter(c => c.method === 'POST').at(-1)!.body.rootFolderPath
    // No Tamil folder picked: the normal one.
    await ipc('server:setOptions', 'radarr', { root: '/movies', profile: 6, profileName: 'HD' })
    assert.equal((await ipc('server:request', tamilMovie)).ok, true); assert.equal(posted(), '/movies')
    const view = await ipc('server:setOptions', 'radarr', { root: '/movies', rootTamil: '/tamil', profile: 6, profileName: 'HD' })
    assert.equal(view.radarr.rootTamil, '/tamil')
    assert.equal((await ipc('server:request', tamilMovie)).ok, true); assert.equal(posted(), '/tamil')
    assert.equal((await ipc('server:request', movie2)).ok, true); assert.equal(posted(), '/movies') // not Tamil
    await ipc('server:setOptions', 'sonarr', { root: '/tv', rootAnime: '/anime', rootTamil: '/tamil-tv', profile: 4, profileName: 'HD-1080p' })
    routes['GET /api/v3/series/lookup'] = ({ url }: any) => [{ ...LOOKUP, tvdbId: Number(url.searchParams.get('term').slice(5)), id: 0 }]
    assert.equal((await ipc('server:request', tamilTv)).ok, true)
    assert.deepEqual([stub.calls.filter(c => c.method === 'POST').at(-1)!.body.rootFolderPath, stub.calls.filter(c => c.method === 'POST').at(-1)!.body.seriesType], ['/tamil-tv', 'standard'])
    // The pure rule, both sides of every fallback.
    const c = { root: '/movies', rootAnime: '/anime', rootTamil: '/tamil' }
    assert.deepEqual([rootFor(c, { media_type: 'movie', original_language: 'ta' }), rootFor(c, { media_type: 'tv', original_language: 'ta' }), rootFor(c, { media_type: 'movie', original_language: 'en' }),
      rootFor(c, { media_type: 'movie', original_language: null }), rootFor(c, { media_type: 'anime' }), rootFor({ root: '/m' }, { media_type: 'movie', original_language: 'ta' }), rootFor({ root: '/tv' }, { media_type: 'anime' })],
      ['/tamil', '/tamil', '/movies', '/movies', '/anime', '/m', '/tv'])
  })
  await test('request needs a folder and a quality profile to have been picked', async () => {
    await ipc('server:setOptions', 'radarr', {})
    const r = await ipc('server:request', movie2)
    assert.deepEqual([r.ok, r.reason], [false, 'not-set'])
    assert.match(r.message, /Pick a root folder and a quality profile for Radarr/)
  })
  await test('the downloads view: both services together; one failing does not hide the other', async () => {
    const q = await ipc('server:queue', true)
    assert.deepEqual([q.configured, q.items.map((i: any) => `${i.service} ${i.percent}`), q.errors], [true, ['sonarr 100', 'radarr 75', 'sonarr 40'], []])
    routes['GET /api/v3/queue'] = ({ url }: any) => url.port === '7878' ? 401 : SONARR_QUEUE
    const half = await ipc('server:queue', true)
    assert.deepEqual([half.items.length, half.errors], [2, [{ service: 'Radarr', message: 'Radarr did not accept the API key' }]])
  })
  await test('requests are remembered; a movie is always added with minimum availability "released"; "Get it when it\'s out" says so', async () => {
    await ipc('server:setOptions', 'radarr', { root: '/movies', profile: 6, profileName: 'HD' })
    setAppState('server_requests', '[]')
    routes['GET /api/v3/movie/lookup/tmdb'] = ({ url }: any) => ({ ...MOVIE_LOOKUP, title: 'Coming Soon', minimumAvailability: 'announced', tmdbId: Number(url.searchParams.get('tmdbId')) })
    const soon = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 1000003, title: 'Coming Soon', episodes_total: 1, airing_status: 'NOT_YET_RELEASED' })
    const r = await ipc('server:request', soon, { via: 'upcoming' })
    assert.equal(r.ok, true); assert.match(r.message, /downloads by itself when it is out/)
    assert.equal(stub.calls.filter(c => c.method === 'POST').at(-1)!.body.minimumAvailability, 'released')
    routes['GET /api/v3/series/lookup'] = ({ url }: any) => [{ ...LOOKUP, tvdbId: Number(url.searchParams.get('term').slice(5)), id: 0 }]
    await ipc('server:request', tv)
    await ipc('server:request', soon, { via: 'nonsense' }) // asked again: replaces the older one, an unknown "via" is a plain request
    assert.deepEqual(loadTracked().map(x => [x.service, x.ref, x.animeId, x.via]), [['radarr', 1000003, soon, 'get'], ['sonarr', 371980, tv, 'get']])
    assert.deepEqual(loadRejected(), [])
    assert.equal(checkTracked([{ service: 'plex', ref: 1, animeId: 1, title: 'x', at: '2026-01-01' }, { service: 'radarr', ref: -1, animeId: 1, title: 'x', at: '2026-01-01' }, null]).length, 0)
  })
  await test('import history: mapped, grouped per title for "Ready to watch", one note per requested title, never twice', async () => {
    const SON = [
      { id: 5001, eventType: 'downloadFolderImported', date: '2026-12-10T10:00:00Z', series: { title: 'Severance', tvdbId: 371980, tmdbId: 95396, images: [{ coverType: 'poster', remoteUrl: 'https://artworks.thetvdb.com/p.jpg' }, { coverType: 'fanart', remoteUrl: 'https://evil.example/x.jpg' }] }, episode: { seasonNumber: 1, episodeNumber: 1 } },
      { id: 5002, eventType: 'downloadFolderImported', date: '2026-12-10T11:00:00Z', series: { title: 'Severance', tvdbId: 371980 }, episode: { seasonNumber: 1, episodeNumber: 2 } },
      { id: 5003, eventType: 'grabbed', date: '2026-12-10T11:00:00Z', series: { title: 'Severance', tvdbId: 371980 } },
      { id: 'x', eventType: 'downloadFolderImported', date: 'never' },
    ]
    const RAD = [{ id: 7001, eventType: 'downloadFolderImported', date: '2026-12-11T09:00:00Z', movie: { title: 'Coming Soon', tmdbId: 1000003, images: [{ coverType: 'poster', remoteUrl: 'http://image.tmdb.org/plain-http.jpg' }] } },
      { id: 7002, eventType: 'downloadFolderImported', date: '2026-12-09T09:00:00Z', movie: { title: 'Fight Club', tmdbId: 550 } }]
    const son = mapImports(SON, 'sonarr'), rad = mapImports(RAD, 'radarr')
    assert.deepEqual(son.map(e => [e.key, e.ref, e.season, e.episode, e.poster]), [['sonarr:5001', 371980, 1, 1, 'https://artworks.thetvdb.com/p.jpg'], ['sonarr:5002', 371980, 1, 2, null]])
    assert.deepEqual([rad[0].poster, mapImports({ records: RAD }, 'radarr'), mapImports(null, 'sonarr')], [null, [], []]) // http poster refused; not a list → nothing
    const g = groupRecent([...son, ...rad])
    assert.deepEqual(g.map(x => [x.title, x.episodes, x.detail]), [['Coming Soon', 1, null], ['Severance', 2, 'S01E02'], ['Fight Club', 1, null]])
    const tracked = checkTracked([{ service: 'sonarr', ref: 371980, animeId: 9, title: 'Severance', at: '2026-12-01T00:00:00Z', via: 'get' }, { service: 'radarr', ref: 1000003, animeId: 8, title: 'Coming Soon', at: '2026-12-01T00:00:00Z', via: 'upcoming' }])
    const first = readyNotes([...son, ...rad], tracked, new Set())
    assert.deepEqual(first.notes.map(n => [n.animeId, n.body]), [[9, 'Severance: 2 new episodes are ready to watch'], [8, 'Coming Soon is on your home server — ready to watch']])
    assert.deepEqual(first.keys.sort(), ['radarr:7001', 'sonarr:5001', 'sonarr:5002']) // Fight Club was not asked for from Home Media: not told
    assert.deepEqual(readyNotes([...son, ...rad], tracked, new Set(first.keys)).notes, [])
    assert.equal(readyNotes([son[1]], tracked, new Set(['sonarr:5001'])).notes[0].body, 'Severance S01E02 is ready to watch')
    // An import from before the request (more than ten minutes) is old news: not told (no flood when switched back on).
    assert.deepEqual(readyNotes([...son, ...rad], checkTracked([{ service: 'sonarr', ref: 371980, animeId: 9, title: 'Severance', at: '2026-12-10T10:30:00Z', via: 'get' }]), new Set()).notes.map(n => n.body), ['Severance S01E02 is ready to watch'])
  })
  await test('the watcher: notifies once per import (also what arrived while the app was closed), not when switched off; "Ready to watch" lists every import', async () => {
    const shown: any[] = [], opened: number[] = []
    let now = Date.parse('2026-12-12T12:00:00Z')
    const w: Record<string, (...a: any[]) => any> = {}
    const { checkReady } = registerWatchHandlers(ctx, { handle: (c, fn) => { w[c] = fn }, open: id => opened.push(id), notify: (n, click) => { shown.push(n); click() }, now: () => now })
    const asked: string[] = []
    routes['GET /api/v3/history/since'] = ({ url }: any) => {
      asked.push(`${url.port} ${url.searchParams.get('date')} ${url.searchParams.get('eventType')}`)
      return url.port === '7878' ? [{ id: 7001, eventType: 'downloadFolderImported', date: '2026-12-11T09:00:00Z', movie: { title: 'Coming Soon', tmdbId: 1000003 } }] : []
    }
    setAppState('server_import_cursor', '')
    // The requests were recorded at the real time; this test's clock is 12 December: dated back to before the imports.
    setAppState('server_requests', JSON.stringify(loadTracked().map(t => ({ ...t, at: '2026-12-01T00:00:00Z' }))))
    assert.equal((await checkReady()).length, 1)
    assert.deepEqual([shown.map(n => n.body), opened.length], [['Coming Soon is on your home server — ready to watch'], 1])
    assert.ok(asked.every(a => a.endsWith(' 3')))
    now += 300_000
    assert.equal((await checkReady()).length, 0) // the same record again: not told twice
    assert.equal(getAppState('server_import_cursor'), String(now))
    await w['server:setNotify'](null, false)
    const before = stub.calls.length
    assert.deepEqual([await checkReady(), stub.calls.length], [[], before]) // off: nothing asked
    now += 60_000
    await w['server:setNotify'](null, true)
    assert.equal(getAppState('server_import_cursor'), String(now)) // back on: from now, not what arrived while off
    const recent = await w['server:recent'](null)
    assert.deepEqual(recent.items.map((i: any) => [i.title, i.mediaType, i.animeId > 0]), [['Coming Soon', 'movie', true]])
    assert.equal(await w['server:dismiss'](null, 'radarr', 1000003, true), true)
    const t = await w['server:tracked'](null)
    assert.deepEqual([t.requests.length, t.rejected], [1, [1000003]])
    sent.push(recent, t)
  })
  await test('nothing any handler returned to the renderer contains an API key', () => {
    assert.ok(sent.length > 25)
    const all = JSON.stringify(sent)
    assert.ok(!all.includes(KEY) && !all.includes(KEY2))
    assert.ok(stub.calls.every(c => !c.url.includes(KEY) && !c.url.includes(KEY2) && !JSON.stringify(c.body ?? '').includes(KEY)))
    assert.ok(stub.calls.filter(c => c.url.includes('ani.zip')).every(c => !JSON.stringify(c.headers).includes(KEY))) // ani.zip never sees a key
  })
  fs.rmSync(dir, { recursive: true, force: true })
}

async function main() {
  await address()
  await client()
  await status()
  await database()
}

main().catch(e => { failed++; console.log(`  ✕ tests crashed\n      ${e?.stack ?? e}`) }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

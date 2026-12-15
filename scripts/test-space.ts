// Tests for the home server's disk-space features: free space and its warning, the season choice of a request, more
// seasons of a series that is already there, removing from the server, and the automatic clean-up rule.
// Stubbed fetch only — no server is contacted. Fixtures follow the Sonarr / Radarr OpenAPI v3 documents (develop):
// RootFolderResource, DiskSpaceResource, SeriesResource / SeasonResource / SeasonStatisticsResource, MovieResource,
// EpisodeFileResource, EpisodeFileListResource, CommandResource. Run: npm run test:space
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAppState, initDatabase, registerAllHandlers, setAppState } from '../electron/database'
import { LOW_SPACE, loadConfig, mapMovieItem, mapQueue, mapSeries, mapSpace, patchService, registerServerHandlers, saveService, seasonChoices, seriesStatus, spaceLow, type QueueItem } from '../electron/home-server'
import { CLEAN_BATCH, CLEAN_LOG_MAX, KEEP_SCORE, checkClean, checkLog, cleanPlan, registerSpaceHandlers, type CleanInput } from '../electron/server-space'
import { fmtBytes, serverScope, spaceText } from '../src/lib/server'

let passed = 0, failed = 0
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
}

const KEY = '0123456789abcdef0123456789abcdef'
const GB = 1024 ** 3, DAY = 86_400_000
const NOW = Date.parse('2026-12-07T12:00:00Z')
const ago = (days: number, ms = 0) => new Date(NOW - days * DAY + ms).toISOString()

// ---------------------------------------------------------------- fixtures

const stats = (files: number, total: number) => ({ episodeFileCount: files, episodeCount: total, totalEpisodeCount: total, sizeOnDisk: files * GB, releaseGroups: [], percentOfEpisodes: total ? files / total * 100 : 0 })
const season = (seasonNumber: number, monitored: boolean, files: number, total: number) => ({ seasonNumber, monitored, statistics: stats(files, total), images: [] })
const SEV = () => ({
  id: 13, title: 'Severance', sortTitle: 'severance', status: 'continuing', ended: false, path: '/tv/Severance', qualityProfileId: 4, seasonFolder: true, monitored: true, monitorNewItems: 'all',
  tvdbId: 371980, tmdbId: 95396, seriesType: 'standard', titleSlug: 'severance', rootFolderPath: '/tv/', tags: [],
  seasons: [season(0, false, 1, 2), season(1, true, 9, 9), season(2, true, 4, 10), season(3, false, 0, 3)], statistics: { seasonCount: 3, ...stats(14, 24) },
})
const JJK = () => ({ ...SEV(), id: 12, title: 'Jujutsu Kaisen', tvdbId: 377543, seriesType: 'anime', path: '/anime/Jujutsu Kaisen', seasons: [season(1, true, 24, 24), season(2, true, 23, 23)], statistics: { seasonCount: 2, ...stats(47, 47) } })
const lookupOf = (s: any) => ({ ...s, id: 0, seasons: s.seasons.map((x: any) => ({ seasonNumber: x.seasonNumber, monitored: true })), statistics: undefined })
const FIGHT = () => ({ id: 3, title: 'Fight Club', status: 'released', path: '/movies/Fight Club (1999)', qualityProfileId: 6, hasFile: true, monitored: true, tmdbId: 550, titleSlug: '550', sizeOnDisk: 9 * GB, statistics: { movieFileCount: 1, sizeOnDisk: 9 * GB } })
const files = (seriesId: number, list: [season: number, count: number][]) => list.flatMap(([seasonNumber, count]) => Array.from({ length: count }, (_, i) => ({ id: seriesId * 1000 + seasonNumber * 100 + i + 1, seriesId, seasonNumber, relativePath: `S${seasonNumber}/E${i + 1}.mkv`, path: `/x/S${seasonNumber}/E${i + 1}.mkv`, size: GB })))
const queueItem = (o: Partial<QueueItem>): QueueItem => ({ service: 'sonarr', id: 1, refId: null, season: null, title: 't', detail: null, percent: 0, size: 0, sizeleft: 0, timeleft: null, status: 'downloading', warning: false, message: null, ...o })

type Route = unknown | ((req: { url: URL; body: any }) => unknown)
/** Routes are "METHOD /path" → json | '' (an empty 200) | status number | 'throw' | function of the request. */
function stubFetch(routes: Record<string, Route>) {
  const calls: { url: string; method: string; key: string; path: string; port: string; query: URLSearchParams; headers: Record<string, string>; body: any }[] = []
  const fetch = async (url: string, init: any) => {
    const u = new URL(url), key = `${init.method ?? 'GET'} ${u.pathname}`, body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ url, method: init.method ?? 'GET', key, path: u.pathname, port: u.port, query: u.searchParams, headers: init.headers ?? {}, body })
    let r = routes[key] ?? routes[`${init.method ?? 'GET'} ${u.pathname.replace(/\/\d+$/, '/{id}')}`]
    if (typeof r === 'function') r = (r as any)({ url: u, body })
    if (r === 'throw') throw new TypeError('fetch failed')
    if (r === '') return new Response('', { status: 200 })
    if (r === undefined || typeof r === 'number') return new Response(JSON.stringify({ message: 'NotFound' }), { status: (r as number) ?? 404 })
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, calls }
}

// ---------------------------------------------------------------- pure parts

async function pure() {
  console.log('\n[Free space]')
  await test('root folders with free and total space: the folder\'s own total (Sonarr), else the disk it is on by the longest matching path (Radarr)', () => {
    const disks = [{ id: 0, path: '/', label: '', freeSpace: 5 * GB, totalSpace: 50 * GB }, { path: '/data', label: 'pool', freeSpace: 300 * GB, totalSpace: 4000 * GB }, { path: '/data/fast', freeSpace: 80 * GB, totalSpace: 500 * GB }, { path: 7 }, null]
    assert.deepEqual(mapSpace([
      { id: 1, path: '/data/media/tv', accessible: true, freeSpace: 300 * GB, totalSpace: 4000 * GB, unmappedFolders: [] }, // Sonarr gives both
      { id: 2, path: '/data/fast/movies/', accessible: true, freeSpace: 80 * GB }, // Radarr: no total → from /data/fast, not /data
      { id: 3, path: '/datastore/x', accessible: false, freeSpace: 5 * GB }, // "/data" is not the beginning of "/datastore": the root disk
      { id: 4, path: '/mnt/other' }, // nothing said about it, and only "/" holds it
    ], disks), [
      { path: '/data/media/tv', accessible: true, free: 300 * GB, total: 4000 * GB, low: true }, // 7.5 % free
      { path: '/data/fast/movies/', accessible: true, free: 80 * GB, total: 500 * GB, low: false },
      { path: '/datastore/x', accessible: false, free: 5 * GB, total: 50 * GB, low: true },
      { path: '/mnt/other', accessible: true, free: 5 * GB, total: 50 * GB, low: true },
    ])
    // Windows paths, and no disk list at all.
    assert.deepEqual(mapSpace([{ path: 'D:\\Media\\TV', freeSpace: 900 * GB }], [{ path: 'D:\\', freeSpace: 900 * GB, totalSpace: 2000 * GB }, { path: 'C:\\', freeSpace: 1, totalSpace: 2 }])[0].total, 2000 * GB)
    assert.deepEqual(mapSpace([{ path: '/tv', freeSpace: 100 * GB }], undefined), [{ path: '/tv', accessible: true, free: 100 * GB, total: null, low: false }])
    assert.deepEqual(mapSpace([{ path: '/tv' }], []), [{ path: '/tv', accessible: true, free: null, total: null, low: false }]) // unknown: never a warning
  })
  await test('hostile values: no path → left out; negative / text sizes → unknown; a total smaller than what is free is not believed', () => {
    assert.deepEqual(mapSpace([null, 7, { path: 7 }, { path: '' }, { path: '/a', freeSpace: -5, totalSpace: 'big' }, { path: '/b', freeSpace: 10 * GB, totalSpace: 5 * GB }, { path: '/c', freeSpace: Infinity }], 'x'),
      [{ path: '/a', accessible: true, free: null, total: null, low: false }, { path: '/b', accessible: true, free: 10 * GB, total: null, low: true }, { path: '/c', accessible: true, free: null, total: null, low: false }])
    for (const bad of [null, undefined, 'x', {}, 5]) assert.deepEqual(mapSpace(bad, bad), [])
    // A reported 0 is a value (full disk: a warning); a missing one falls back to the disk, and without one it is unknown.
    const disk = [{ path: '/', freeSpace: 50 * GB, totalSpace: 100 * GB }]
    assert.deepEqual([mapSpace([{ path: '/tv', freeSpace: 0 }], disk)[0], mapSpace([{ path: '/tv' }], disk)[0], mapSpace([{ path: '/tv', freeSpace: null }], [])[0]].map(f => [f.free, f.low]), [[0, true], [50 * GB, false], [null, false]])
  })
  await test('the warning: under 20 GB, or under 10 % of the disk; one constant; unknown space never warns', () => {
    assert.deepEqual(LOW_SPACE, { bytes: 20 * GB, share: 0.1 })
    assert.deepEqual([spaceLow(20 * GB - 1, null), spaceLow(20 * GB, null), spaceLow(0, null), spaceLow(null, null), spaceLow(null, 100 * GB)], [true, false, true, false, false])
    assert.deepEqual([spaceLow(99 * GB, 1000 * GB), spaceLow(100 * GB, 1000 * GB), spaceLow(30 * GB, 100 * GB), spaceLow(30 * GB, 0)], [true, false, false, false])
  })
  await test('how it is said: sizes in GB / TB, "space unknown" when the server does not say', () => {
    assert.deepEqual([fmtBytes(0), fmtBytes(512 * 1024 ** 2), fmtBytes(1.5 * GB), fmtBytes(120 * GB), fmtBytes(2048 * GB)], ['0 GB', '0.5 GB', '1.5 GB', '120 GB', '2 TB'])
    assert.equal(spaceText({ path: '/tv', accessible: true, free: 120 * GB, total: 2048 * GB, low: false }), '120 GB free of 2 TB')
    assert.equal(spaceText({ path: '/tv', accessible: true, free: 12 * GB, total: null, low: true }), '12 GB free')
    assert.deepEqual([spaceText({ path: '/tv', accessible: true, free: null, total: null, low: false }), spaceText(null)], ['space unknown', 'space unknown'])
  })

  console.log('\n[Season choice]')
  const LOOKUP = [{ seasonNumber: 2, monitored: true }, { seasonNumber: 0, monitored: false }, { seasonNumber: 1, monitored: true, statistics: { totalEpisodeCount: 9 } }, { seasonNumber: 1 }, { seasonNumber: -1 }, { seasonNumber: '3' }, null]
  await test('a TV show: every regular season ticked, specials not; episode counts when the server gives them', () => {
    assert.deepEqual(seasonChoices(LOOKUP, false, null), [{ season: 0, episodes: null, ticked: false }, { season: 1, episodes: 9, ticked: true }, { season: 2, episodes: null, ticked: true }])
    for (const bad of [null, 'x', {}, 7]) assert.deepEqual(seasonChoices(bad, false, null), [])
  })
  await test('an anime entry: only the season it is; a season that is not known (or specials) → nothing ticked', () => {
    const ticked = (entry: number | null | undefined) => seasonChoices(LOOKUP, true, entry).filter(s => s.ticked).map(s => s.season)
    assert.deepEqual([ticked(2), ticked(1), ticked(null), ticked(undefined), ticked(-1), ticked(0), ticked(7)], [[2], [1], [], [], [], [0], []]) // an entry that IS the specials season has it ticked
  })
  await test('status counts the seasons that were asked for: watched-for ones and any with a file; all or none of them → the whole series as before', () => {
    const info = mapSeries(SEV())!
    assert.deepEqual(seriesStatus(info, []), { service: 'sonarr', state: 'present', monitored: true, have: 13, total: 19, scope: 'seasons', seasons: [1, 2], downloading: null }) // season 3 (3 episodes, not asked for) is not counted
    assert.equal(serverScope(seriesStatus(info, []) as any), 'Episodes on your home server — seasons 1, 2 (the ones asked for)')
    const all = mapSeries({ ...SEV(), seasons: [season(0, true, 2, 2), season(1, true, 9, 9), season(2, false, 1, 10)] })!
    assert.deepEqual([seriesStatus(all, []).scope, seriesStatus(all, []).have, seriesStatus(all, []).total, seriesStatus(all, []).seasons], ['series', 10, 19, undefined]) // season 2 has a file: counted; specials never
    const none = mapSeries({ ...SEV(), seasons: [season(1, false, 0, 9), season(2, false, 0, 10)] })!
    assert.deepEqual([seriesStatus(none, []).scope, seriesStatus(none, []).total], ['series', 19])
    assert.deepEqual([seriesStatus(info, [], 2).scope, seriesStatus(info, [], 2).total, seriesStatus(info, [], 3).monitored], ['season', 10, false]) // an anime entry's own season: as before
  })

  console.log('\n[Auto-clean rule]')
  const movies = new Map([[550, mapMovieItem(FIGHT())!]]), series = new Map([[371980, mapSeries(SEV())!], [377543, mapSeries(JJK())!]])
  const eps = (id: number, numbers: number[], at: string | null) => numbers.map(episode => ({ anime_id: id, episode, watched_at: at }))
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
  const MOVIE = { id: 1, title: 'Fight Club', media_type: 'movie', tmdb_id: 550, my_status: 'completed', my_score: 7, progress: 1, rewatch_count: 0, airing_status: 'FINISHED', episodes_total: 1 }
  const TV = { id: 2, title: 'Severance', media_type: 'tv', tmdb_id: 95396, tvdb_id: 371980, my_status: 'watching', my_score: null, progress: 22, rewatch_count: 0, airing_status: 'RELEASING', episodes_total: 22 }
  const ANIME = { id: 3, title: 'Jujutsu Kaisen 2nd Season', media_type: 'anime', format: 'TV', tvdb_id: 377543, tvdb_season: 2, my_status: 'completed', my_score: null, progress: 23, rewatch_count: 0, airing_status: 'FINISHED', episodes_total: 23 }
  const TMDB_SEASONS = [{ season: 1, episodes: range(1, 9) }, { season: 2, episodes: range(10, 19) }, { season: 3, episodes: range(20, 22) }]
  const base = (over: Partial<CleanInput> = {}): CleanInput => ({
    rows: [MOVIE], events: eps(1, [1], ago(30)), movies, series, queue: { sonarr: [], radarr: [] }, seasonsOf: id => id === 95396 ? TMDB_SEASONS : [], settings: { days: 14, keepScored: true }, now: NOW, ...over,
  })
  const found = (over: Partial<CleanInput> = {}) => cleanPlan(base(over)).map(p => `${p.title}${p.scope === 'season' ? ` S${p.season}` : ''}`)

  await test('a movie: Completed and last watched long enough ago → removed, with its size', () => {
    assert.deepEqual(cleanPlan(base()), [{ animeId: 1, title: 'Fight Club', scope: 'movie', files: 1, size: 9 * GB, watchedAt: NOW - 30 * DAY, tmdbId: 550, serverId: 3 }])
  })
  await test('the day limit: exactly N days ago counts, a moment less does not; the newest watch decides; N is the setting', () => {
    assert.deepEqual(found({ events: eps(1, [1], ago(14)) }), ['Fight Club'])
    assert.deepEqual(found({ events: eps(1, [1], ago(14, 1)) }), [])
    assert.deepEqual(found({ events: [...eps(1, [1], ago(400)), ...eps(1, [1], ago(2))] }), []) // watched again two days ago
    assert.deepEqual([found({ settings: { days: 1, keepScored: true }, events: eps(1, [1], ago(1)) }), found({ settings: { days: 31, keepScored: true } })], [['Fight Club'], []])
    assert.deepEqual(found({ events: eps(1, [1], '2026-11-01 10:00:00') }), ['Fight Club']) // SQLite's own time format, read as UTC
    assert.deepEqual(found({ events: eps(1, [1], '2026-11-23 12:00:01') }), []) // 14 days minus a second, not shifted by the local time zone
  })
  await test('never: no watch event, a time that cannot be read, a time in the future', () => {
    for (const events of [[], eps(1, [1], null), eps(1, [1], 'yesterday'), eps(1, [1], ''), eps(1, [1], new Date(NOW + DAY).toISOString()), [...eps(1, [1], ago(30)), ...eps(1, [1], 'garbage')], eps(9, [1], ago(30))])
      assert.deepEqual(found({ events }), [], JSON.stringify(events))
  })
  await test('never: an entry that is not Completed (a movie) / not Watching or Completed (a season)', () => {
    for (const my_status of ['watching', 'plan_to_watch', 'on_hold', 'dropped', null, undefined, '']) assert.deepEqual(found({ rows: [{ ...MOVIE, my_status }] }), [], String(my_status))
    const watched = eps(2, range(1, 9), ago(30))
    for (const my_status of ['plan_to_watch', 'on_hold', 'dropped', null]) assert.deepEqual(found({ rows: [{ ...TV, my_status }], events: watched }), [], String(my_status))
    for (const my_status of ['watching', 'completed']) assert.deepEqual(found({ rows: [{ ...TV, my_status }], events: watched }), ['Severance S1'], my_status)
    assert.deepEqual(found({ rows: [], events: watched }), []) // not in the library: there is no row to consider at all
  })
  await test('never: a title scored 8 or higher while "keep" is on', () => {
    assert.equal(KEEP_SCORE, 8)
    assert.deepEqual([found({ rows: [{ ...MOVIE, my_score: 8 }] }), found({ rows: [{ ...MOVIE, my_score: 10 }] }), found({ rows: [{ ...MOVIE, my_score: 7 }] }), found({ rows: [{ ...MOVIE, my_score: null }] })], [[], [], ['Fight Club'], ['Fight Club']])
    assert.deepEqual(found({ rows: [{ ...MOVIE, my_score: 10 }], settings: { days: 14, keepScored: false } }), ['Fight Club'])
    assert.deepEqual(found({ rows: [{ ...TV, my_score: 9 }], events: eps(2, range(1, 9), ago(30)) }), [])
  })
  await test('never: a download of it in the queue (any state), a queue or a list that could not be read, a service that is not set up', () => {
    for (const status of ['downloading', 'queued', 'paused', 'completed', 'failed', 'importBlocked', 'unknown']) assert.deepEqual(found({ queue: { sonarr: [], radarr: [queueItem({ service: 'radarr', refId: 3, status })] } }), [], status)
    assert.deepEqual(found({ queue: { sonarr: [], radarr: [queueItem({ service: 'radarr', refId: 4 })] } }), ['Fight Club']) // another movie's download
    assert.deepEqual(found({ queue: { sonarr: [queueItem({ refId: 3 })], radarr: [] } }), ['Fight Club']) // Sonarr's id 3 is not Radarr's
    assert.deepEqual([found({ queue: { sonarr: [], radarr: null } }), found({ movies: null })], [[], []])
    const tv = { rows: [TV], events: eps(2, range(1, 9), ago(30)) }
    assert.deepEqual([found({ ...tv, queue: { sonarr: [queueItem({ refId: 13, season: 1 })], radarr: [] } }), found({ ...tv, queue: { sonarr: [queueItem({ refId: 13, season: null })], radarr: [] } })], [[], []])
    assert.deepEqual([found({ ...tv, queue: { sonarr: [queueItem({ refId: 13, season: 2 })], radarr: [] } }), found({ ...tv, queue: { sonarr: [queueItem({ refId: 12, season: 1 })], radarr: [] } })], [['Severance S1'], ['Severance S1']])
    assert.deepEqual([found({ ...tv, queue: { sonarr: null, radarr: [] } }), found({ ...tv, series: null })], [[], []])
  })
  await test('never: nothing on the server to remove (no file, not there, no id to match by)', () => {
    assert.deepEqual(found({ movies: new Map([[550, { ...mapMovieItem(FIGHT())!, hasFile: false }]]) }), [])
    assert.deepEqual([found({ movies: new Map() }), found({ rows: [{ ...MOVIE, tmdb_id: null }] }), found({ rows: [{ ...MOVIE, tmdb_id: '550' }] }), found({ rows: [{ ...MOVIE, id: 'x' }] }), found({ rows: [null, 7, {}] })], [[], [], [], [], []])
    const all = eps(2, range(1, 22), ago(30))
    assert.deepEqual(found({ rows: [{ ...TV, airing_status: 'FINISHED' }], events: all }), ['Severance S1', 'Severance S2']) // season 2: watched, 4 of its files are there; season 3: no file
    assert.deepEqual([found({ rows: [{ ...TV, tvdb_id: null }], events: all }), found({ rows: [{ ...TV, tvdb_id: 5 }], events: all })], [[], []])
  })
  await test('a TV season: every episode watched, the newest long enough ago; an unwatched or recently watched episode keeps the season', () => {
    assert.deepEqual(cleanPlan(base({ rows: [TV], events: [...eps(2, range(1, 8), ago(60)), ...eps(2, [9], ago(20))] })), [{ animeId: 2, title: 'Severance', scope: 'season', season: 1, files: 9, size: 9 * GB, watchedAt: NOW - 20 * DAY, tvdbId: 371980, serverId: 13 }])
    assert.deepEqual(found({ rows: [TV], events: eps(2, range(1, 8), ago(60)) }), []) // episode 9 not watched
    assert.deepEqual(found({ rows: [TV], events: [...eps(2, range(1, 8), ago(60)), ...eps(2, [9], ago(3))] }), [])
    assert.deepEqual(found({ rows: [TV], events: [...eps(2, range(1, 9), ago(60)), ...eps(2, [4], ago(1))] }), []) // one episode watched again yesterday
    assert.deepEqual(found({ rows: [TV], events: eps(2, range(1, 9), ago(60)), seasonsOf: () => [] }), []) // Senpai does not know the show's seasons
  })
  await test('never: the latest season of a show that has not ended; a season Senpai and the server count differently', () => {
    const four = new Map([[371980, mapSeries({ ...SEV(), seasons: [season(1, true, 9, 9), season(2, true, 10, 10), season(3, true, 3, 3)] })!]])
    const all = eps(2, range(1, 22), ago(30))
    assert.deepEqual(found({ rows: [TV], events: all, series: four }), ['Severance S1', 'Severance S2']) // season 3 is the latest of a running show
    for (const airing_status of ['RELEASING', 'NOT_YET_RELEASED', null, undefined, 'HIATUS']) assert.deepEqual(found({ rows: [{ ...TV, airing_status }], events: all, series: four }), ['Severance S1', 'Severance S2'], String(airing_status))
    for (const airing_status of ['FINISHED', 'CANCELLED']) assert.deepEqual(found({ rows: [{ ...TV, airing_status }], events: all, series: four }), ['Severance S1', 'Severance S2', 'Severance S3'], airing_status)
    // The server lists a later season than Senpai knows: Senpai's last one is not "the latest", but the count must still agree.
    const later = new Map([[371980, mapSeries({ ...SEV(), seasons: [season(1, true, 9, 9), season(2, true, 10, 10), season(3, true, 3, 3), season(4, true, 0, 8)] })!]])
    assert.deepEqual(found({ rows: [TV], events: all, series: later }), ['Severance S1', 'Severance S2', 'Severance S3'])
    const off = new Map([[371980, mapSeries({ ...SEV(), seasons: [season(1, true, 8, 8), season(2, true, 11, 11)] })!]]) // TVDB splits the seasons differently
    assert.deepEqual(found({ rows: [{ ...TV, airing_status: 'FINISHED' }], events: all, series: off }), [])
  })
  await test('an anime entry that is one season: removed when it has ended and all of it was watched; never when the match is not certain', () => {
    const watched = eps(3, range(1, 23), ago(40))
    assert.deepEqual(cleanPlan(base({ rows: [ANIME], events: watched })), [{ animeId: 3, title: 'Jujutsu Kaisen 2nd Season', scope: 'season', season: 2, files: 23, size: 23 * GB, watchedAt: NOW - 40 * DAY, tvdbId: 377543, serverId: 12 }])
    assert.deepEqual(found({ rows: [{ ...ANIME, media_type: null }], events: watched }), ['Jujutsu Kaisen 2nd Season S2'])
    assert.deepEqual(found({ rows: [ANIME], events: eps(3, range(1, 22), ago(40)) }), [])
    for (const over of [{ airing_status: 'RELEASING' }, { airing_status: null }, { tvdb_season: -1 }, { tvdb_season: null }, { tvdb_season: 0 }, { tvdb_season: 5 }, { tvdb_id: null }, { format: 'MOVIE' }, { episodes_total: null }, { episodes_total: 0 },
      { episodes_total: 12 } /* the server's season holds 23: it is shared with another entry */, { episodes_total: 24 }, { my_status: 'on_hold' }, { my_score: 9 }])
      assert.deepEqual(found({ rows: [{ ...ANIME, ...over }], events: eps(3, range(1, 24), ago(40)) }), [], JSON.stringify(over))
  })
  await test('progress decides, not the history: marked unwatched, one episode short, or being watched again → never, whatever the old watch events say', () => {
    const tvAll = eps(2, range(1, 22), ago(60)), animeAll = eps(3, range(1, 23), ago(60)), movieSeen = eps(1, [1], ago(60))
    // Start rewatch: Watching, progress back to 0, a rewatch count; every old event is still there.
    assert.deepEqual(found({ rows: [{ ...TV, my_status: 'watching', progress: 0, rewatch_count: 1 }], events: tvAll }), [])
    assert.deepEqual(found({ rows: [{ ...ANIME, my_status: 'watching', progress: 0, rewatch_count: 1 }], events: animeAll }), [])
    assert.deepEqual(found({ rows: [{ ...MOVIE, my_status: 'watching', progress: 0, rewatch_count: 1 }], events: movieSeen }), [])
    // … also once the rewatch has passed season 1 again: while it is being rewatched nothing of it goes.
    assert.deepEqual(found({ rows: [{ ...TV, my_status: 'watching', progress: 12, rewatch_count: 2 }], events: tvAll }), [])
    assert.deepEqual(found({ rows: [{ ...TV, my_status: 'watching', progress: 12, rewatch_count: '1' }], events: tvAll }), [])
    // … and when the rewatch is finished it counts again (Completed, full progress).
    assert.deepEqual(found({ rows: [{ ...ANIME, my_status: 'completed', progress: 23, rewatch_count: 1 }], events: animeAll }), ['Jujutsu Kaisen 2nd Season S2'])
    // Marked unwatched: progress moved back, the events stayed.
    assert.deepEqual(found({ rows: [{ ...TV, progress: 0 }], events: tvAll }), [])
    assert.deepEqual(found({ rows: [{ ...TV, progress: 8 }], events: tvAll }), []) // one short of season 1 (episodes 1–9)
    assert.deepEqual(found({ rows: [{ ...TV, progress: 9 }], events: tvAll }), ['Severance S1']) // season 2 (to 19) not reached
    assert.deepEqual(found({ rows: [{ ...TV, progress: 18, airing_status: 'FINISHED' }], events: tvAll }), ['Severance S1'])
    assert.deepEqual(found({ rows: [{ ...TV, progress: 19, airing_status: 'FINISHED' }], events: tvAll }), ['Severance S1', 'Severance S2'])
    assert.deepEqual([found({ rows: [{ ...ANIME, progress: 22 }], events: animeAll }), found({ rows: [{ ...ANIME, progress: 0 }], events: animeAll }), found({ rows: [{ ...ANIME, my_status: 'watching', progress: 23 }], events: animeAll })], [[], [], ['Jujutsu Kaisen 2nd Season S2']])
    assert.deepEqual([found({ rows: [{ ...MOVIE, progress: 0 }], events: movieSeen }), found({ rows: [{ ...MOVIE, progress: null }], events: movieSeen }), found({ rows: [{ ...MOVIE, progress: '1' }], events: movieSeen })], [[], [], []])
    for (const progress of [undefined, null, 'x', -1, 1.5, NaN]) assert.deepEqual(found({ rows: [{ ...TV, progress }], events: tvAll }), [], String(progress))
  })
  await test('the keep-score rule reads any number: 8.5 and "9" protect, 7.9 does not', () => {
    const got = (my_score: unknown, keepScored = true) => found({ rows: [{ ...MOVIE, my_score }], settings: { days: 14, keepScored } }).length
    assert.deepEqual([got(8), got(8.5), got('9'), got(10), got(7.9), got('7'), got(null), got('x'), got(8.5, false)], [0, 0, 0, 0, 1, 1, 1, 1, 1])
  })
  await test('a season several anime entries share: removed only when every one of them qualifies and together they are the season; one kept, unwatched, planned or of unknown length protects it', () => {
    // Season 1 of the server's series (24 episodes) is two entries of the list: 12 + 12.
    const A = { ...ANIME, id: 10, title: 'First cour', tvdb_season: 1, episodes_total: 12, progress: 12 }, B = { ...ANIME, id: 11, title: 'Second cour', tvdb_season: 1, episodes_total: 12, progress: 12 }
    const seen = [...eps(10, range(1, 12), ago(90)), ...eps(11, range(1, 12), ago(30))]
    assert.deepEqual(cleanPlan(base({ rows: [A, B], events: seen })), [{ animeId: 10, title: 'First cour', scope: 'season', season: 1, files: 24, size: 24 * GB, watchedAt: NOW - 30 * DAY, tvdbId: 377543, serverId: 12 }])
    assert.deepEqual(found({ rows: [B, A], events: seen }).length, 1) // once, whichever comes first
    assert.deepEqual(found({ rows: [A], events: seen }), []) // alone it is half the season: not certain
    for (const over of [{ my_score: 9 }, { my_score: 8.5 }, { progress: 11 }, { my_status: 'plan_to_watch', progress: 0 }, { my_status: 'on_hold' }, { my_status: 'dropped' }, { my_status: 'watching', rewatch_count: 1 }, { episodes_total: null }, { episodes_total: 13, progress: 13 }, { airing_status: 'RELEASING' }, { format: 'MOVIE' }]) {
      assert.deepEqual(found({ rows: [A, { ...B, ...over }], events: [...seen, ...eps(11, [13], ago(30))] }), [], `second: ${JSON.stringify(over)}`)
      assert.deepEqual(found({ rows: [{ ...A, ...over }, B], events: [...seen, ...eps(10, [13], ago(90))] }), [], `first: ${JSON.stringify(over)}`)
    }
    assert.deepEqual(found({ rows: [A, B], events: [...eps(10, range(1, 12), ago(90)), ...eps(11, range(1, 12), ago(3))] }), []) // the other entry was watched three days ago
    assert.deepEqual(found({ rows: [A, B], events: eps(10, range(1, 12), ago(90)) }), [])
    // The same series in the list as a TV show too: whose progress counts is not clear — neither is touched.
    const show = { ...TV, id: 12, tmdb_id: 95396, tvdb_id: 377543, airing_status: 'FINISHED' }
    assert.deepEqual(found({ rows: [ANIME, show], events: [...eps(3, range(1, 23), ago(40)), ...eps(12, range(1, 22), ago(40))] }), [])
  })
  await test('longest-watched first; the rule itself does not cap (the run does)', () => {
    const rows = [MOVIE, { ...TV, airing_status: 'FINISHED' }, ANIME]
    const events = [...eps(1, [1], ago(20)), ...eps(2, range(1, 9), ago(90)), ...eps(3, range(1, 23), ago(40))]
    assert.deepEqual(found({ rows, events }), ['Severance S1', 'Jujutsu Kaisen 2nd Season S2', 'Fight Club'])
    const many = Array.from({ length: 12 }, (_, i) => ({ ...MOVIE, id: 100 + i, title: `M${i}`, tmdb_id: 1000 + i }))
    const lots = new Map(many.map(m => [m.tmdb_id, { id: m.id, tmdbId: m.tmdb_id, title: m.title, monitored: true, hasFile: true, size: GB }]))
    assert.equal(cleanPlan(base({ rows: many, events: many.flatMap(m => eps(m.id, [1], ago(30))), movies: lots })).length, 12)
    // The rule never asks for a whole series: a movie, or one numbered season.
    assert.ok(cleanPlan(base({ rows, events })).every(p => p.scope === 'movie' || (p.scope === 'season' && p.season! >= 1)))
    assert.ok(CLEAN_BATCH <= 5)
  })
  await test('settings and log as stored: only an exact `true` switches it on; days 1–3650 (else 14); the log is checked and capped', () => {
    assert.deepEqual(checkClean(null), { on: false, days: 14, keepScored: true })
    assert.deepEqual(checkClean({ on: true, days: 3, keepScored: false }), { on: true, days: 3, keepScored: false })
    for (const on of ['true', 1, 'yes', {}, [], null, undefined]) assert.equal(checkClean({ on }).on, false, String(on))
    for (const days of [0, -1, 0.5, '7', null, 1e9, NaN]) assert.equal(checkClean({ on: true, days }).days, 14, String(days))
    assert.deepEqual([checkClean({ days: 1 }).days, checkClean({ days: 3650 }).days, checkClean({ keepScored: 0 }).keepScored, checkClean('x').on], [1, 3650, true, false])
    const entry = { title: 'T', what: 'Movie', size: 5, at: ago(1) }
    assert.deepEqual(checkLog([entry, null, { title: 7 }, { ...entry, size: -1, extra: 'x' }, 'x']), [entry, { ...entry, size: 0 }])
    assert.equal(checkLog(Array.from({ length: 80 }, () => entry)).length, CLEAN_LOG_MAX)
    assert.deepEqual([checkLog('x'), checkLog(null), CLEAN_LOG_MAX], [[], [], 50])
  })
}

// ---------------------------------------------------------------- handlers

async function handlers() {
  const wasm = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-space-test-'))
  await initDatabase(wasm, path.join(dir, 'senpai.db'))
  const db: Record<string, (...a: any[]) => any> = {}
  registerAllHandlers({ handle: (name: string, fn: any) => { db[name] = fn } } as any)
  const call = (name: string, ...args: any[]) => db[name](null, ...args)

  const tv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 95396, title: 'Severance', episodes_total: 22, airing_status: 'RELEASING' })
  const anime = call('db:upsertAnime', { anilist_id: 145064, title: 'Jujutsu Kaisen 2nd Season', episodes_total: 23, format: 'TV', airing_status: 'FINISHED' })
  const spread = call('db:upsertAnime', { anilist_id: 555006, title: 'Two seasons in one entry', episodes_total: 2, format: 'TV', airing_status: 'FINISHED' })
  const movie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 550, title: 'Fight Club', episodes_total: 1, airing_status: 'FINISHED' })
  const film = call('db:upsertAnime', { anilist_id: 555007, title: 'Jujutsu Kaisen 0', episodes_total: 1, format: 'MOVIE' })
  const done = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 1399, title: 'Ended show', episodes_total: 4, airing_status: 'FINISHED' })
  setAppState('tmdb_tv_95396', JSON.stringify({ seasons: [[1, 9], [2, 10], [3, 3]].map(([s, n]) => ({ season: s, episodes: Array.from({ length: n }, (_, i) => ({ episode: i + 1 })) })) }))
  setAppState('tmdb_tv_1399', JSON.stringify({ seasons: [[1, 2], [2, 2]].map(([s, n]) => ({ season: s, episodes: Array.from({ length: n }, (_, i) => ({ episode: i + 1 })) })) }))

  // The stubbed servers' state.
  let seriesList: any[] = [], movieList: any[] = [FIGHT()], fileList = [...files(13, [[0, 1], [1, 9], [2, 4]]), ...files(12, [[1, 24], [2, 23]])]
  let sonarrQueue: any[] = [], sonarrVersion = '4.0.9.2244', episodeList: any[] = []
  const ENDED = () => ({ ...SEV(), id: 20, title: 'Ended show', status: 'ended', tvdbId: 1399000, seasons: [season(1, true, 2, 2), season(2, true, 2, 2)], statistics: stats(4, 4) })
  const byQuery = (list: () => any[], name: string) => ({ url }: any) => { const id = url.searchParams.get(name); return id ? list().filter(x => String(x[name]) === id) : list() }
  const routes: Record<string, Route> = {
    'GET /api/v3/rootfolder': ({ url }: any) => url.port === '7878' ? [{ id: 1, path: '/movies', accessible: true, freeSpace: 12 * GB }] : [{ id: 1, path: '/tv', accessible: true, freeSpace: 300 * GB, totalSpace: 4000 * GB }, { id: 2, path: '/anime', accessible: true, freeSpace: 900 * GB, totalSpace: 4000 * GB }],
    'GET /api/v3/qualityprofile': [{ id: 4, name: 'HD-1080p' }],
    'GET /api/v3/system/status': ({ url }: any) => url.port === '7878' ? { appName: 'Radarr', version: '5.2.6.8376' } : { appName: 'Sonarr', version: sonarrVersion },
    'GET /api/v3/diskspace':({ url }: any) => url.port === '7878' ? [{ path: '/', freeSpace: 12 * GB, totalSpace: 500 * GB }] : [],
    'GET /api/v3/series': byQuery(() => seriesList, 'tvdbId'), 'GET /api/v3/movie': byQuery(() => movieList, 'tmdbId'),
    'GET /api/v3/series/lookup': ({ url }: any) => { const id = Number(url.searchParams.get('term').slice(5)); const have = seriesList.find(s => s.tvdbId === id); return have ? [have] : [SEV(), JJK(), ENDED()].filter(s => s.tvdbId === id).map(lookupOf) },
    'POST /api/v3/series': ({ body }: any) => ({ ...body, id: 99 }),
    'GET /api/v3/queue': ({ url }: any) => ({ records: url.port === '7878' ? [] : sonarrQueue }),
    'GET /api/v3/episodefile': byQuery(() => fileList, 'seriesId'),
    'GET /api/v3/episode': byQuery(() => episodeList, 'seriesId'), 'PUT /api/v3/episode/monitor': '',
    'PUT /api/v3/series/{id}': ({ body }: any) => body, 'POST /api/v3/command': ({ body }: any) => ({ id: 5, name: body.name, status: 'queued' }),
    'DELETE /api/v3/episodefile/bulk': {}, 'DELETE /api/v3/series/{id}': '', 'DELETE /api/v3/movie/{id}': '',
    'GET /mappings': ({ url }: any) => {
      const id = url.searchParams.get('anilist_id')
      return id === '145064' ? { episodes: Object.fromEntries(Array.from({ length: 23 }, (_, i) => [String(i + 1), { seasonNumber: 2, episodeNumber: i + 1 }])), mappings: { thetvdb_id: 377543 } }
        : id === '555006' ? { episodes: { 1: { seasonNumber: 1, episodeNumber: 24 }, 2: { seasonNumber: 2, episodeNumber: 1 } }, mappings: { thetvdb_id: 377543 } } : 404
    },
  }
  const stub = stubFetch(routes)
  const h: Record<string, (...a: any[]) => any> = {}
  const handle = (c: string, fn: any) => { h[c] = fn }
  let told = 0, now = NOW
  const ctx = registerServerHandlers({ tvdbId: async (id: number) => id === 95396 ? 371980 : id === 1399 ? 1399000 : null }, () => { told++ }, { handle, fetch: stub.fetch })
  const { runClean } = registerSpaceHandlers(ctx, { handle, now: () => now })
  /** A run as if the last one was long ago (the once-a-day limit has its own test). */
  const run = () => { now += 2 * 3_600_000 /* past any back-off */; setAppState('server_clean_ran', '0'); return runClean() }
  const ran = () => getAppState('server_clean_ran')
  const sent: unknown[] = []
  const ipc = async (name: string, ...args: any[]) => { const r = await h[name](null, ...args); sent.push(r); return r }
  const since = (n: number) => stub.calls.slice(n).filter(c => !c.url.includes('ani.zip'))
  const writes = (n: number) => since(n).filter(c => c.method !== 'GET').map(c => `${c.method} ${c.path}`)
  const setUp = () => {
    saveService(loadConfig(), 'sonarr', { url: 'http://192.168.1.50:8989', key: KEY }); saveService(loadConfig(), 'radarr', { url: 'http://192.168.1.50:7878', key: KEY })
    patchService('sonarr', { root: '/tv', rootAnime: '/anime', profile: 4, profileName: 'HD-1080p' }); patchService('radarr', { root: '/movies', profile: 6, profileName: 'HD' })
    ctx.api.clear()
  }

  console.log('\n[Handlers: nothing set up]')
  await test('without a server nothing is asked: no plan, no removal, no clean-up run, an empty preview', async () => {
    for (const r of [await ipc('server:plan', movie), await ipc('server:plan', tv), await ipc('server:removePlan', movie), await ipc('server:remove', movie, 'movie'), await ipc('server:remove', tv, 'series'), await ipc('server:moreSeasons', tv, [1])]) assert.deepEqual([r.ok, r.reason], [false, 'not-set'])
    setAppState('server_clean', JSON.stringify({ on: true, days: 1, keepScored: false }))
    assert.deepEqual(await run(), [])
    const view = await ipc('server:clean')
    assert.deepEqual([view.configured, view.preview, view.more, view.settings.on], [false, [], 0, false]) // "on" in the saved text means nothing without the servers it was given for
    // It cannot be switched on without Sonarr or Radarr.
    assert.deepEqual([(await ipc('server:setClean', { on: true, days: 3, keepScored: true })).settings, JSON.parse(getAppState('server_clean')!)], [{ on: false, days: 3, keepScored: true }, { on: false, days: 3, keepScored: true }])
    assert.equal(stub.calls.length, 0)
    setAppState('server_clean', 'null')
  })

  setUp()
  console.log('\n[Handlers: free space]')
  await test('Settings: the folders with the room on their disks, total from the disk list where the folder has none', async () => {
    const s = await ipc('server:options', 'sonarr'), r = await ipc('server:options', 'radarr')
    assert.deepEqual(s.roots, [{ path: '/tv', accessible: true, free: 300 * GB, total: 4000 * GB, low: true }, { path: '/anime', accessible: true, free: 900 * GB, total: 4000 * GB, low: false }])
    assert.deepEqual(r.roots, [{ path: '/movies', accessible: true, free: 12 * GB, total: 500 * GB, low: true }])
  })
  await test('"Get this": the room on the folder the title would go to; unknown space (or no answer about it) never stops the plan', async () => {
    const m = await ipc('server:plan', movie)
    assert.deepEqual(m, { ok: true, service: 'radarr', folder: '/movies', space: { path: '/movies', accessible: true, free: 12 * GB, total: 500 * GB, low: true } })
    assert.deepEqual([(await ipc('server:plan', tv)).space.path, (await ipc('server:plan', anime)).space.path], ['/tv', '/anime'])
    ctx.api.clear(); const roots = routes['GET /api/v3/rootfolder']
    routes['GET /api/v3/rootfolder'] = 500
    assert.deepEqual([(await ipc('server:plan', movie)).ok, (await ipc('server:plan', movie)).space], [true, null])
    routes['GET /api/v3/rootfolder'] = roots; ctx.api.clear()
    patchService('radarr', { root: '/elsewhere' })
    assert.equal((await ipc('server:plan', movie)).space, null) // a folder the server does not list: unknown
    patchService('radarr', { root: '/movies' })
  })

  console.log('\n[Handlers: season choice]')
  const posts = () => stub.calls.filter(c => c.key === 'POST /api/v3/series')
  await test('the confirmation lists the seasons: a TV show with all regular ones ticked, an anime with its own, an unknown season with none', async () => {
    const p = await ipc('server:plan', tv)
    assert.deepEqual([p.ok, p.exists, p.releasing, p.entrySeason], [true, false, true, undefined])
    assert.deepEqual(p.seasons, [{ season: 0, episodes: null, ticked: false }, { season: 1, episodes: null, ticked: true }, { season: 2, episodes: null, ticked: true }, { season: 3, episodes: null, ticked: true }])
    const a = await ipc('server:plan', anime)
    assert.deepEqual([a.entrySeason, a.releasing, a.seasons.filter((s: any) => s.ticked).map((s: any) => s.season)], [2, false, [2]])
    const u = await ipc('server:plan', spread)
    assert.deepEqual([u.ok, u.entrySeason, u.seasons.map((s: any) => s.ticked)], [true, null, [false, false]])
    assert.deepEqual([(await ipc('server:plan', film)).reason, (await ipc('server:plan', 987654)).reason, (await ipc('server:plan', 'x')).reason], ['not-found', 'not-found', 'not-found'])
  })
  const body = async (id: number, o?: any) => { const n = posts().length; const r = await ipc('server:request', id, o); return { r, sent: posts().slice(n).map(c => c.body) } }
  const monitored = (b: any) => b.seasons.filter((s: any) => s.monitored).map((s: any) => s.seasonNumber)
  await test('a TV show, nothing chosen: every regular season, and — still coming out — later ones too; only those are monitored and searched', async () => {
    const { r, sent: [b] } = await body(tv)
    assert.deepEqual([r.ok, r.message], [true, 'Severance was added to Sonarr — it is searching for seasons 1, 2, 3 now'])
    assert.deepEqual(b.seasons, [{ seasonNumber: 0, monitored: false }, { seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }, { seasonNumber: 3, monitored: true }])
    // 'skip': Sonarr keeps the season flags as sent; each episode is monitored when its season is; the search takes the monitored ones.
    assert.deepEqual([b.addOptions, b.monitored, b.monitorNewItems, b.rootFolderPath, b.qualityProfileId, b.seriesType], [{ monitor: 'skip', searchForMissingEpisodes: true, searchForCutoffUnmetEpisodes: false }, true, 'all', '/tv', 4, 'standard'])
  })
  await test('a TV show, some seasons; specials when asked for; "new episodes" off', async () => {
    const some = await body(tv, { seasons: [2] })
    assert.deepEqual([monitored(some.sent[0]), some.r.message], [[2], 'Severance was added to Sonarr — it is searching for season 2 now'])
    const specials = await body(tv, { seasons: [1, 0, 1] })
    assert.deepEqual([monitored(specials.sent[0]), specials.r.message], [[0, 1], 'Severance was added to Sonarr — it is searching for seasons specials, 1 now'])
    assert.deepEqual([(await body(tv, { seasons: [1], future: false })).sent[0].monitorNewItems, (await body(tv, { seasons: [1], future: true })).sent[0].monitorNewItems, (await body(tv, { seasons: [1], future: 'no' })).sent[0].monitorNewItems], ['none', 'all', 'all'])
    // A title that has ended has no "new episodes": never 'all', whatever is sent.
    assert.deepEqual([(await body(done, { seasons: [1], future: true })).sent[0].monitorNewItems, monitored((await body(done)).sent[0])], ['none', [1, 2]])
  })
  await test('an anime entry: only the season it is, into the anime folder; a season that is not known must be picked — nothing is sent otherwise', async () => {
    const own = await body(anime)
    assert.deepEqual([monitored(own.sent[0]), own.sent[0].seriesType, own.sent[0].rootFolderPath, own.sent[0].monitorNewItems, own.sent[0].addOptions.monitor], [[2], 'anime', '/anime', 'none', 'skip'])
    assert.deepEqual(monitored((await body(anime, { seasons: [1, 2] })).sent[0]), [1, 2]) // the user may tick more
    // Still airing: later seasons (other entries of the list) come only when that is asked for — off unless ticked.
    const airing = (airing_status: string) => assert.equal(call('db:upsertAnime', { anilist_id: 145064, title: 'Jujutsu Kaisen 2nd Season', episodes_total: 23, format: 'TV', airing_status }), anime)
    airing('RELEASING')
    assert.deepEqual([(await body(anime)).sent[0].monitorNewItems, (await body(anime, { future: 'yes' })).sent[0].monitorNewItems, (await body(anime, { future: false })).sent[0].monitorNewItems, (await body(anime, { future: true })).sent[0].monitorNewItems], ['none', 'none', 'none', 'all'])
    airing('FINISHED')
    const none = await body(spread)
    assert.deepEqual([none.r.ok, none.r.reason, none.r.message, none.sent.length], [false, 'rejected', 'Pick the seasons to get first', 0])
    assert.deepEqual(monitored((await body(spread, { seasons: [1] })).sent[0]), [1])
  })
  await test('what is sent is checked: only seasons of that series, as whole numbers in a list; nothing is posted otherwise', async () => {
    for (const seasons of [[], [9], [1, 9], ['1'], [1.5], [null], 'all', 1, {}, null, [-1], [NaN]]) {
      const { r, sent } = await body(tv, { seasons })
      assert.deepEqual([r.ok, r.reason, sent.length], [false, 'rejected', 0], JSON.stringify(seasons))
    }
    assert.deepEqual([(await body(film)).r.ok, (await body(987654)).r.reason, (await body('x' as any)).r.reason], [false, 'not-found', 'not-found'])
  })

  await test('Sonarr 3 (or a version that cannot be read) cannot take a season choice: the whole series is added the v3 way, and the confirmation is told', async () => {
    for (const version of ['3.0.10.1567', '2.0.0.5344', 'nightly', 'v4']) {
      sonarrVersion = version; ctx.api.clear()
      const p = await ipc('server:plan', anime)
      assert.equal(p.wholeOnly, true, version)
      const { r, sent: [b] } = await body(anime, { seasons: [2], future: false })
      assert.deepEqual([r.ok, r.message], [true, 'Jujutsu Kaisen was added to Sonarr — the whole series (season choice needs Sonarr 4); it is searching for the episodes now'], version)
      // Nothing v3 does not know is added: no 'skip'; monitorNewItems and the seasons stay as the lookup itself gave them (future: false is not applied).
      assert.deepEqual([b.addOptions, b.monitorNewItems !== lookupOf(JJK()).monitorNewItems,b.seasons, b.seriesType, b.rootFolderPath, b.languageProfileId], [{ monitor: 'all', searchForMissingEpisodes: true }, false, lookupOf(JJK()).seasons, 'anime', '/anime', 1], version)
      assert.equal((await body(spread)).r.ok, true) // no season to pick on v3: not refused
    }
    for (const version of ['4.0.0.1', '5.0.0.12', '10.1.0.0']) {
      sonarrVersion = version; ctx.api.clear()
      assert.deepEqual([(await ipc('server:plan', anime)).wholeOnly, (await body(anime)).sent[0].addOptions.monitor], [undefined, 'skip'], version)
    }
    sonarrVersion = '4.0.9.2244'; ctx.api.clear()
  })

  console.log('\n[Handlers: more seasons of a series that is already there]')
  await test('already in Sonarr: the plan shows what is watched for and downloaded, with nothing ticked', async () => {
    seriesList = [SEV(), JJK()]; ctx.api.clear()
    const p = await ipc('server:plan', tv)
    assert.deepEqual([p.exists, p.seasons], [true, [
      { season: 0, episodes: 2, ticked: false, monitored: false, have: 1 }, { season: 1, episodes: 9, ticked: false, monitored: true, have: 9 },
      { season: 2, episodes: 10, ticked: false, monitored: true, have: 4 }, { season: 3, episodes: 3, ticked: false, monitored: false, have: 0 }]])
    assert.deepEqual([(await ipc('server:request', tv)).reason, (await ipc('server:request', tv, { seasons: [3] })).reason], ['exists', 'exists'])
  })
  await test('"Get more seasons": the series goes back whole with those seasons watched for, then one search per new season', async () => {
    const n = stub.calls.length, before = told
    const r = await ipc('server:moreSeasons', tv, [3, 0, 1])
    assert.deepEqual([r.ok, r.message], [true, 'Severance: Sonarr is searching for season specials, 3 now']) // season 1 was watched for already
    const w = since(n).filter(c => c.method !== 'GET')
    assert.deepEqual(w.map(c => `${c.method} ${c.path}`), ['PUT /api/v3/series/13', 'POST /api/v3/command', 'POST /api/v3/command'])
    assert.deepEqual(w[0].body, { ...SEV(), monitored: true, seasons: [season(0, true, 1, 2), season(1, true, 9, 9), season(2, true, 4, 10), season(3, true, 0, 3)] })
    assert.deepEqual([w[1].body, w[2].body], [{ name: 'SeasonSearch', seriesId: 13, seasonNumber: 0 }, { name: 'SeasonSearch', seriesId: 13, seasonNumber: 3 }])
    assert.equal(since(n)[0].url, 'http://192.168.1.50:8989/api/v3/series?tvdbId=371980') // read right before, by the row's own TVDB id
    assert.equal(told, before + 1)
    // A series Sonarr holds but does not watch at all is switched on with them.
    seriesList = [{ ...SEV(), monitored: false }]
    const m = stub.calls.length
    await ipc('server:moreSeasons', tv, [3])
    assert.deepEqual([since(m).find(c => c.method === 'PUT')!.body.monitored, since(m).filter(c => c.key === 'POST /api/v3/command').map(c => c.body.seasonNumber)], [true, [3]])
    seriesList = [SEV(), JJK()]
  })
  await test('a series that is switched off in Sonarr: its old season flags do not come to life — only the seasons asked for go on, the rest is switched off, and that is said', async () => {
    seriesList = [{ ...SEV(), monitored: false }]; ctx.api.clear() // seasons 1 and 2 still carry "monitored" from before
    // Nothing of it is "watched for" while the series is off.
    assert.deepEqual((await ipc('server:plan', tv)).seasons.map((s: any) => s.monitored), [false, false, false, false])
    const n = stub.calls.length
    const r = await ipc('server:moreSeasons', tv, [3])
    const put = since(n).find(c => c.method === 'PUT')!
    assert.deepEqual([put.body.monitored, put.body.seasons.map((s: any) => [s.seasonNumber, s.monitored])], [true, [[0, false], [1, false], [2, false], [3, true]]])
    assert.deepEqual(since(n).filter(c => c.key === 'POST /api/v3/command').map(c => c.body.seasonNumber), [3])
    assert.equal(r.message, 'Severance: Sonarr is searching for season 3 now (the series was switched off in Sonarr: it is on again, with season 1, 2 switched off so that only what you asked for is fetched)')
    // A season that carried the flag and IS asked for stays on, and is searched: it was not live before.
    const m = stub.calls.length
    await ipc('server:moreSeasons', tv, [1, 3])
    assert.deepEqual([since(m).find(c => c.method === 'PUT')!.body.seasons.filter((s: any) => s.monitored).map((s: any) => s.seasonNumber), since(m).filter(c => c.key === 'POST /api/v3/command').map(c => c.body.seasonNumber)], [[1, 3], [1, 3]])
    // A series that is on: the other seasons are left exactly as they are.
    seriesList = [SEV(), JJK()]
    const k = stub.calls.length
    await ipc('server:moreSeasons', tv, [3])
    assert.deepEqual(since(k).find(c => c.method === 'PUT')!.body.seasons.map((s: any) => s.monitored), [false, true, true, true])
  })
  await test('one change at a time per server: a removal and "Get more seasons" started together do not interleave — the second reads the series only after the first has finished', async () => {
    // The stubbed Sonarr keeps what it is sent, as the real one does.
    let live = SEV()
    const get = routes['GET /api/v3/series'], put = routes['PUT /api/v3/series/{id}']
    routes['GET /api/v3/series'] = () => [live]
    routes['PUT /api/v3/series/{id}'] = ({ body }: any) => { live = body; return body }
    fileList = [...files(13, [[0, 1], [1, 9], [2, 4]]), ...files(12, [[1, 24], [2, 23]])]
    const n = stub.calls.length
    const [removed, more] = await Promise.all([h['server:remove'](null, tv, 'season', 2), h['server:moreSeasons'](null, tv, [3])])
    assert.deepEqual([removed.ok, more.ok], [true, true])
    assert.deepEqual(since(n).filter(c => c.port === '8989' && !c.path.includes('system')).map(c => `${c.method} ${c.path}`), [
      'GET /api/v3/series', 'GET /api/v3/episodefile', 'PUT /api/v3/series/13', 'DELETE /api/v3/episodefile/bulk', // the removal, whole
      'GET /api/v3/series', 'PUT /api/v3/series/13', 'POST /api/v3/command']) // then the other, from a fresh read
    // Season 2 stays switched off (an older read sent back would have switched it on again), season 3 is on.
    assert.deepEqual(live.seasons.map((s: any) => [s.seasonNumber, s.monitored]), [[0, false], [1, true], [2, false], [3, true]])
    // A failure in the first does not hold the second up.
    routes['GET /api/v3/episodefile'] = 'throw'
    const [bad, good] = await Promise.all([h['server:remove'](null, tv, 'season', 1), h['server:moreSeasons'](null, tv, [0])])
    assert.deepEqual([bad.ok, good.ok, live.seasons[0].monitored], [false, true, true])
    routes['GET /api/v3/episodefile'] = byQuery(() => fileList, 'seriesId'); routes['GET /api/v3/series'] = get; routes['PUT /api/v3/series/{id}'] = put
  })
  await test('refused without a write: seasons that are already watched for, not of the series, not a list; a series that is not there; a movie', async () => {
    for (const [id, seasons, reason] of [[tv, [1, 2], 'rejected'], [tv, [9], 'rejected'], [tv, [3, 9], 'rejected'], [tv, [], 'rejected'], [tv, ['3'], 'rejected'], [tv, 3, 'rejected'], [tv, null, 'rejected'], [done, [1], 'not-found'], [movie, [1], 'not-found'], [film, [1], 'not-found'], [987654, [1], 'not-found']] as const) {
      const n = stub.calls.length, r = await ipc('server:moreSeasons', id, seasons)
      assert.deepEqual([r.ok, r.reason, writes(n)], [false, reason, []], JSON.stringify([id, seasons]))
    }
  })
  await test('said as it is: the change was refused → no search; the change went through but a search could not be started → said, with which', async () => {
    routes['PUT /api/v3/series/{id}'] = 500
    let n = stub.calls.length
    assert.deepEqual([(await ipc('server:moreSeasons', tv, [3])).ok, writes(n)], [false, ['PUT /api/v3/series/13']])
    routes['PUT /api/v3/series/{id}'] = ({ body }: any) => body
    routes['POST /api/v3/command'] = ({ body }: any) => body.seasonNumber === 3 ? 500 : { id: 1 }
    n = stub.calls.length
    const r = await ipc('server:moreSeasons', tv, [0, 3])
    assert.deepEqual([r.ok, r.message, writes(n).length], [false, 'Sonarr now watches for season specials, 3 of Severance, but the search for season 3 could not be started — start it in Sonarr', 3])
    routes['POST /api/v3/command'] = ({ body }: any) => ({ id: 5, name: body.name })
  })

  console.log('\n[Handlers: remove from server]')
  const library = () => JSON.stringify([call('db:getLibrary'), call('db:getWatchEvents', tv), call('db:getWatchEvents', movie), call('db:getWatchEvents', anime)])
  for (const [id, my_status, progress, episodes] of [[tv, 'watching', 9, 9], [movie, 'completed', 1, 1], [anime, 'completed', 23, 23]] as const) {
    call('db:upsertLibraryEntry', { anime_id: id, my_status, progress, my_score: 7 })
    for (let e = 1; e <= episodes; e++) call('db:addWatchEvent', { anime_id: id, episode: e, source: 'in-app', watched_at: ago(30) })
  }
  call('db:upsertLibraryEntry', { anime_id: spread, my_status: 'plan_to_watch', progress: 0 }) // another entry of the same series
  const kept = library()
  await test('what would be deleted is asked from the server: a movie; a TV show by season (those with files) or whole; an anime entry its own season', async () => {
    const start = stub.calls.length
    assert.deepEqual(await ipc('server:removePlan', movie), { ok: true, service: 'radarr', title: 'Fight Club', options: [{ scope: 'movie', files: 1, size: 9 * GB }] })
    assert.deepEqual(await ipc('server:removePlan', tv), { ok: true, service: 'sonarr', title: 'Severance', options: [
      { scope: 'season', season: 0, files: 1, size: GB }, { scope: 'season', season: 1, files: 9, size: 9 * GB }, { scope: 'season', season: 2, files: 4, size: 4 * GB }, { scope: 'series', files: 14, size: 14 * GB }] })
    // An anime entry is one season of a series other entries share: the whole series is marked, with the other library entries it takes.
    assert.deepEqual((await ipc('server:removePlan', anime)).options, [{ scope: 'season', season: 2, files: 23, size: 23 * GB }, { scope: 'series', files: 47, size: 47 * GB, shared: true, others: ['Two seasons in one entry'] }])
    // Season not known: the whole series is the only choice, with the same warning.
    assert.deepEqual((await ipc('server:removePlan', spread)).options, [{ scope: 'series', files: 47, size: 47 * GB, shared: true, others: ['Jujutsu Kaisen 2nd Season'] }])
    assert.ok((await ipc('server:removePlan', tv)).options.every((o: any) => !o.shared && !o.others)) // a TV show is one entry: nothing shared
    // A server season that holds more than the entry's episodes is marked: other entries' episodes are in it.
    const part = call('db:upsertAnime', { anilist_id: 555008, title: 'First cour', episodes_total: 12, format: 'TV', airing_status: 'FINISHED' })
    const mappings = routes['GET /mappings']
    routes['GET /mappings'] = { episodes: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(i + 1), { seasonNumber: 1, episodeNumber: i + 1 }])), mappings: { thetvdb_id: 377543 } }
    assert.deepEqual((await ipc('server:removePlan', part)).options[0], { scope: 'season', season: 1, files: 24, size: 24 * GB, shared: true })
    // Another library entry saved as that same season: named. An entry whose own episode count is not known: shared cannot be ruled out.
    const part2 = call('db:upsertAnime', { anilist_id: 555009, title: 'Second cour', episodes_total: 12, format: 'TV', airing_status: 'FINISHED' })
    const unknown = call('db:upsertAnime', { anilist_id: 555011, title: 'Length not known', format: 'TV' })
    await ipc('server:removePlan', part2) // matched (season 1 saved)
    call('db:upsertLibraryEntry', { anime_id: part2, my_status: 'plan_to_watch', progress: 0 })
    assert.deepEqual((await ipc('server:removePlan', part)).options[0], { scope: 'season', season: 1, files: 24, size: 24 * GB, shared: true, others: ['Second cour'] })
    assert.deepEqual([(await ipc('server:removePlan', unknown)).options[0].shared, (await ipc('server:removePlan', unknown)).options[0].others], [true, ['Second cour']])
    call('db:deleteLibraryEntry', part2)
    assert.deepEqual((await ipc('server:removePlan', unknown)).options[0], { scope: 'season', season: 1, files: 24, size: 24 * GB, shared: true })
    routes['GET /mappings'] = mappings
    // A download of the title in the queue is said (removing stays possible).
    sonarrQueue = [{ id: 900, seriesId: 13, seasonNumber: 2, size: 10, sizeleft: 5, status: 'downloading' }]; ctx.api.clear()
    assert.deepEqual([(await ipc('server:removePlan', tv)).downloading, (await ipc('server:removePlan', anime)).downloading, (await ipc('server:removePlan', movie)).downloading], [true, undefined, undefined])
    sonarrQueue = []; ctx.api.clear()
    assert.deepEqual([(await ipc('server:removePlan', done)).reason, (await ipc('server:removePlan', film)).reason, (await ipc('server:removePlan', 987654)).reason], ['not-found', 'not-found', 'not-found'])
    assert.equal(writes(start).filter(w => w.startsWith('DELETE')).length, 0)
  })
  await test('a movie: deleted in Radarr with its files, not put on the exclusion list; the id is the server\'s own of that moment', async () => {
    await ipc('server:removePlan', movie) // the dialog was opened while Radarr had it as id 3 …
    movieList = [{ ...FIGHT(), id: 31 }, { ...FIGHT(), id: 5, tmdbId: 551, title: 'Another' }] // … and it was added again since
    const n = stub.calls.length, before = told
    const r = await ipc('server:remove', movie, 'movie')
    assert.deepEqual(r, { ok: true, message: 'Fight Club was removed from the server (1 file)' })
    const [read, del] = since(n)
    assert.equal(read.url, 'http://192.168.1.50:7878/api/v3/movie?tmdbId=550')
    assert.deepEqual([del.method, del.url, since(n).length], ['DELETE', 'http://192.168.1.50:7878/api/v3/movie/31?deleteFiles=true&addImportExclusion=false', 2])
    assert.deepEqual([del.headers['X-Api-Key'], del.body, told], [KEY, undefined, before + 1])
    movieList = []
    assert.deepEqual([(await ipc('server:remove', movie, 'movie')).reason, writes(n).length], ['not-found', 1]) // gone: nothing more is sent
    movieList = [FIGHT()]
  })
  await test('a season: first no longer watched for, then its files — and only its files — deleted in one request; the series stays', async () => {
    const n = stub.calls.length
    const r = await ipc('server:remove', tv, 'season', 2)
    assert.deepEqual(r, { ok: true, message: 'Season 2 of Severance was removed from the server (4 files)' })
    const w = since(n)
    assert.deepEqual(w.map(c => `${c.method} ${c.path}`), ['GET /api/v3/series', 'GET /api/v3/episodefile', 'PUT /api/v3/series/13', 'DELETE /api/v3/episodefile/bulk'])
    assert.deepEqual(w[2].body, { ...SEV(), seasons: [season(0, false, 1, 2), season(1, true, 9, 9), season(2, false, 4, 10), season(3, false, 0, 3)] })
    assert.equal(w[1].query.get('seriesId'), '13')
    assert.deepEqual(w[3].body, { episodeFileIds: [13201, 13202, 13203, 13204] })
    // A season nobody watches for: no change to the series, just the files. One without files on disk: nothing to delete, not offered.
    const m = stub.calls.length
    assert.equal((await ipc('server:remove', tv, 'season', 0)).message, 'Specials of Severance was removed from the server (1 file)')
    assert.deepEqual([writes(m), since(m).at(-1)!.body], [['DELETE /api/v3/episodefile/bulk'], { episodeFileIds: [13001] }])
    // … but its episodes monitored one by one (My List's rolling) are switched off first, or Sonarr fetches them again.
    episodeList = [{ id: 501, seriesId: 13, seasonNumber: 0, episodeNumber: 1, monitored: true }, { id: 502, seriesId: 13, seasonNumber: 1, episodeNumber: 1, monitored: true }]
    const e = stub.calls.length
    await ipc('server:remove', tv, 'season', 0)
    assert.deepEqual([writes(e), since(e).find(c => c.key === 'PUT /api/v3/episode/monitor')!.body], [['PUT /api/v3/episode/monitor', 'DELETE /api/v3/episodefile/bulk'], { episodeIds: [501], monitored: false }])
    episodeList = []
    const k = stub.calls.length
    assert.deepEqual([(await ipc('server:remove', tv, 'season', 3)).reason, writes(k)], ['rejected', []])
    // The series says the season has files but none are listed any more: nothing to remove — said so, nothing changed.
    const all = fileList; fileList = fileList.filter(f => !(f.seriesId === 13 && f.seasonNumber === 2))
    const gone = await ipc('server:remove', tv, 'season', 2)
    assert.deepEqual([gone.ok, gone.reason, gone.message, writes(k)], [false, 'rejected', 'There are no files of season 2 of Severance on the server', []])
    fileList = all
    // The files of another series are never in the list, even if the server answers with them.
    routes['GET /api/v3/episodefile'] = () => fileList
    const j = stub.calls.length
    await ipc('server:remove', tv, 'season', 1)
    assert.deepEqual(since(j).at(-1)!.body.episodeFileIds, files(13, [[1, 9]]).map(f => f.id))
    routes['GET /api/v3/episodefile'] = byQuery(() => fileList, 'seriesId')
  })
  await test('an anime entry: its own season, whatever is sent; the whole series only as the explicit other choice', async () => {
    const n = stub.calls.length
    assert.equal((await ipc('server:remove', anime, 'season')).message, 'Season 2 of Jujutsu Kaisen was removed from the server (23 files)')
    assert.deepEqual([since(n).find(c => c.method === 'PUT')!.url.endsWith('/api/v3/series/12'), since(n).at(-1)!.body.episodeFileIds.length, since(n).at(-1)!.body.episodeFileIds.every((id: number) => id > 12200 && id < 12300)], [true, 23, true])
    assert.equal((await ipc('server:remove', anime, 'season', 2)).ok, true)
    for (const other of [1, 0, 3, '2', 2.5]) { const m = stub.calls.length; assert.deepEqual([(await ipc('server:remove', anime, 'season', other)).reason, writes(m)], ['rejected', []], String(other)) }
    const m = stub.calls.length
    assert.deepEqual([(await ipc('server:remove', spread, 'season')).reason, (await ipc('server:remove', spread, 'season', 1)).reason, writes(m)], ['rejected', 'rejected', []]) // not one season: no season to remove
  })
  await test('the whole show: deleted in Sonarr with its files, not put on the exclusion list', async () => {
    seriesList = [{ ...SEV(), id: 77 }, JJK()] // re-read: the id is 77 now
    const n = stub.calls.length
    assert.deepEqual(await ipc('server:remove', tv, 'series'), { ok: true, message: 'Whole series of Severance was removed from the server (14 files)' })
    assert.deepEqual(since(n).filter(c => c.method !== 'GET').map(c => `${c.method} ${c.url}`), ['DELETE http://192.168.1.50:8989/api/v3/series/77?deleteFiles=true&addImportListExclusion=false'])
    seriesList = [SEV(), JJK()]
  })
  await test('partial failure is said as it is: files not deleted after the season was switched off; nothing deleted when it could not be switched off', async () => {
    routes['DELETE /api/v3/episodefile/bulk'] = 500
    const r = await ipc('server:remove', tv, 'season', 1)
    assert.deepEqual([r.ok, r.message], [false, 'Season 1 of Severance is no longer watched for in Sonarr, but its files were NOT deleted: Sonarr answered with an error (HTTP 500)'])
    routes['GET /api/v3/episodefile'] = 'throw' // the files cannot be listed: nothing is changed at all
    const m = stub.calls.length
    assert.deepEqual([(await ipc('server:remove', tv, 'season', 1)).ok, writes(m)], [false, []])
    routes['GET /api/v3/episodefile'] = byQuery(() => fileList, 'seriesId'); routes['DELETE /api/v3/episodefile/bulk'] = {}
    routes['PUT /api/v3/series/{id}'] = 500
    const n = stub.calls.length
    assert.deepEqual([(await ipc('server:remove', tv, 'season', 1)).ok, writes(n)], [false, ['PUT /api/v3/series/13']])
    routes['PUT /api/v3/series/{id}'] = ({ body }: any) => body
    routes['DELETE /api/v3/movie/{id}'] = 500
    assert.deepEqual([(await ipc('server:remove', movie, 'movie')).ok, (await ipc('server:remove', movie, 'movie')).reason], [false, 'unreachable'])
    routes['DELETE /api/v3/movie/{id}'] = ''
  })
  await test('arguments are checked: a scope the title does not have, an unknown scope, no such row, a season that is not a whole number of that show', async () => {
    const bad: [unknown, unknown, unknown?][] = [[movie, 'series'], [movie, 'season', 1], [tv, 'movie'], [anime, 'movie'], [tv, 'everything'], [tv, null], [tv, undefined], [tv, { scope: 'series' }], [tv, 'season'], [tv, 'season', '1'], [tv, 'season', 9], [tv, 'season', 1.5],
      [tv, 'season', -1], [tv, 'season', [1]], [987654, 'movie'], ['13', 'series'], [null, 'series'], [{ id: tv }, 'series'], [film, 'series'], [done, 'series']]
    for (const [id, scope, s] of bad) {
      const n = stub.calls.length, r = await ipc('server:remove', id, scope, s)
      assert.deepEqual([r.ok, writes(n)], [false, []], JSON.stringify([id, scope, s]))
    }
  })
  await test('nothing destructive can be aimed with a server id or a path from the renderer: only the row\'s own title is ever touched', async () => {
    const n = stub.calls.length
    // Extra arguments and ids that are the SERVER's (12, 13, 3, 31) are either not Senpai rows of that kind or are ignored.
    await ipc('server:remove', tv, 'series', 12); await ipc('server:remove', movie, 'movie', 31); await ipc('server:remove', tv, 'season', 1, { seriesId: 12, episodeFileIds: [12101], path: '/anime' })
    await (h['server:remove'] as any)(null, tv, 'series', undefined, 12, '/api/v3/series/12')
    for (const c of since(n).filter(c => c.method === 'DELETE' || c.method === 'PUT')) {
      assert.ok(/^\/api\/v3\/(series\/13|movie\/3|episodefile\/bulk)$/.test(c.path), c.path)
      if (c.path.endsWith('/bulk')) assert.ok(c.body.episodeFileIds.every((id: number) => id > 13100 && id < 13200), JSON.stringify(c.body))
      assert.ok(!JSON.stringify(c.body ?? '').includes('/anime/') || c.method === 'PUT')
    }
    assert.ok(since(n).some(c => c.method === 'DELETE'))
    assert.ok(since(n).every(c => !c.url.includes('/series/12')))
  })
  await test('removing never touches the library: the entry, its progress, score and history are as they were', () => {
    assert.equal(library(), kept)
    assert.equal(call('db:getLibraryEntry', tv).progress, 9)
  })

  console.log('\n[Handlers: auto-clean]')
  const state = () => JSON.parse(getAppState('server_clean') ?? 'null')
  const logged = () => JSON.parse(getAppState('server_clean_log') ?? '[]')
  await test('off by default; the settings are checked when saved; the preview shows what it would remove while it is still off', async () => {
    seriesList = [SEV(), JJK()]; movieList = [FIGHT()]; ctx.api.clear()
    now = Date.now() + 30 * DAY // the watch events above were written just now (the database stamps them itself): 30 days later
    const v = await ipc('server:clean')
    assert.deepEqual([v.settings, v.configured, v.batch, v.keepScore, v.log], [{ on: false, days: 14, keepScored: true }, true, 5, 8, []])
    // tv: season 1 watched (season 2 is not, season 3 neither) · movie: completed · anime: season 2 complete — all 30 days ago.
    assert.deepEqual(v.preview.map((p: any) => `${p.title} · ${p.what} · ${p.size / GB}`).sort(), ['Fight Club · Movie · 9', 'Jujutsu Kaisen 2nd Season · Season 2 · 23', 'Severance · Season 1 · 9'])
    assert.deepEqual([v.more, Math.abs(Date.parse(v.preview[0].watchedAt) - Date.now()) < 120_000], [0, true])
    assert.deepEqual((await ipc('server:setClean', { on: 'yes', days: 0, keepScored: 'x' })).settings, { on: false, days: 14, keepScored: true })
    assert.deepEqual((await ipc('server:setClean', { on: false, days: 45, keepScored: false })).settings, { on: false, days: 45, keepScored: false })
    assert.deepEqual([(await ipc('server:clean')).preview, state()], [[], { on: false, days: 45, keepScored: false }]) // nothing is 45 days old
    assert.deepEqual((await ipc('server:setClean', null)).settings, { on: false, days: 14, keepScored: true })
  })
  await test('switched off: a run makes no request at all and removes nothing', async () => {
    const n = stub.calls.length
    assert.deepEqual([await run(), stub.calls.length - n, logged()], [[], 0, []])
  })
  await test('the switch can only be set from its own channel: not through the general settings channel, not by a backup file', async () => {
    assert.deepEqual([call('db:getAppState', 'server_clean'), call('db:setAppState', 'server_clean', JSON.stringify({ on: true, days: 1 })), call('db:setAppState', 'server_clean_log', '[]'), call('db:getAppState', 'server_clean_log')], [null, false, false, null])
    call('db:importData', JSON.stringify({ app_state: [{ key: 'server_clean', value: JSON.stringify({ on: true, days: 1, keepScored: false }) }, { key: 'server_clean_log', value: '[{"title":"x","what":"y","at":"z"}]' }] }))
    assert.deepEqual([state().on, logged(), call('db:exportData').includes('server_clean')], [false, [], false])
    // With a log and saved settings of its own: a backup changes neither.
    const own = [{ title: 'Kept', what: 'Movie', size: 1, at: ago(3) }]
    setAppState('server_clean_log', JSON.stringify(own)); setAppState('server_clean', JSON.stringify({ on: false, days: 30, keepScored: true }))
    call('db:importData', JSON.stringify({ app_state: [{ key: 'server_clean', value: JSON.stringify({ on: true, days: 1, keepScored: false }) }, { key: 'server_clean_log', value: '[]' }, { key: 'device_id', value: 'x' }, { key: 'home_server', value: '{}' }] }))
    assert.deepEqual([state(), logged(), !!loadConfig().sonarr], [{ on: false, days: 30, keepScored: true }, own, true])
    setAppState('server_clean_log', '[]'); setAppState('server_clean', 'null')
    const n = stub.calls.length
    assert.deepEqual([await run(), stub.calls.length - n], [[], 0])
  })
  await test('switched on: a run removes what the preview showed through the same delete, writes each removal to the log, and leaves the library alone', async () => {
    await ipc('server:setClean', { on: true, days: 14, keepScored: true })
    sonarrQueue = [{ id: 900, seriesId: 12, seasonNumber: 2, size: 10, sizeleft: 5, status: 'downloading', episode: { seasonNumber: 2, episodeNumber: 3 } }] // the anime season has a download running
    const n = stub.calls.length
    const removed = await run()
    assert.deepEqual(removed.map(r => `${r.title} · ${r.what} · ${r.size / GB}`).sort(), ['Fight Club · Movie · 9', 'Severance · Season 1 · 9'])
    assert.deepEqual(writes(n).sort(), ['DELETE /api/v3/episodefile/bulk', 'DELETE /api/v3/movie/3', 'PUT /api/v3/series/13'])
    assert.deepEqual(since(n).find(c => c.key === 'DELETE /api/v3/episodefile/bulk')!.body, { episodeFileIds: files(13, [[1, 9]]).map(f => f.id) })
    const byTitle = (l: any[]) => [...l].sort((a, b) => a.title.localeCompare(b.title))
    assert.deepEqual(byTitle(logged()), [{ title: 'Fight Club', what: 'Movie', size: 9 * GB, at: new Date(now).toISOString() }, { title: 'Severance', what: 'Season 1', size: 9 * GB, at: new Date(now).toISOString() }])
    assert.deepEqual(byTitle((await ipc('server:clean')).log).map((l: any) => l.title), ['Fight Club', 'Severance'])
    assert.equal(library(), kept)
    sonarrQueue = []
  })
  await test('at most once a day, also after a restart: the time of the last run is saved, and a run less than 24 hours later asks nothing', async () => {
    assert.equal(getAppState('server_clean_ran'), String(now))
    let n = stub.calls.length
    assert.deepEqual([await runClean(), stub.calls.length - n], [[], 0])
    // "After a restart": new handlers over the same saved state.
    const again = registerSpaceHandlers(ctx, { handle: () => {}, now: () => now + DAY - 1 })
    assert.deepEqual([await again.runClean(), stub.calls.length - n], [[], 0])
    now += DAY; setAppState('server_clean_log', '[]'); ctx.api.clear()
    n = stub.calls.length
    assert.equal((await runClean()).length, 3) // a day later it runs (the stub still has the files; the anime's download is over)
    assert.ok(writes(n).length > 0)
    assert.deepEqual([call('db:getAppState', 'server_clean_ran'), call('db:setAppState', 'server_clean_ran', '0'), getAppState('server_clean_ran')], [null, false, String(now)])
    // A season whose files are gone by the time of the run is not a removal: not logged.
    const all = fileList; fileList = fileList.filter(f => f.seriesId !== 13); setAppState('server_clean_log', '[]')
    // (The log carries the SERVER's title of what was deleted: "Jujutsu Kaisen", not the entry's "… 2nd Season".)
    assert.deepEqual([(await run()).map(r => r.title).sort(), logged().map((l: any) => l.title).sort()], [['Fight Club', 'Jujutsu Kaisen'], ['Fight Club', 'Jujutsu Kaisen']])
    fileList = all
  })
  await test('switching it on is not a run: the first removal is a day away; so is the first one after a backup was restored', async () => {
    await ipc('server:setClean', { on: false, days: 14, keepScored: true })
    setAppState('server_clean_ran', '0'); setAppState('server_clean_log', '[]'); ctx.api.clear()
    const v = await ipc('server:setClean', { on: true, days: 14, keepScored: true })
    assert.deepEqual([v.settings.on, v.paused, ran(), v.nextRun, state().for], [true, false, String(now), new Date(now + DAY).toISOString(), { sonarr: 'http://192.168.1.50:8989', radarr: 'http://192.168.1.50:7878' }])
    let n = stub.calls.length
    assert.deepEqual([await runClean(), stub.calls.length - n], [[], 0])
    now += DAY - 1
    assert.deepEqual([await runClean(), stub.calls.length - n], [[], 0])
    // Changing the days while it is on is not switching it on: the clock is not started again.
    const before = ran()
    assert.deepEqual([(await ipc('server:setClean', { on: true, days: 20, keepScored: true })).settings.days, ran()], [20, before])
    await ipc('server:setClean', { on: true, days: 14, keepScored: true })
    now += 1
    n = stub.calls.length
    assert.equal((await runClean()).length, 3)
    // A backup is restored: its watch history could decide what goes — nothing for a day (measured by the real clock).
    now = Date.now() + 1000; setAppState('server_clean_ran', '0'); setAppState('server_clean_log', '[]')
    call('db:importData', JSON.stringify({ watch_event: [{ anime_id: movie, episode: 1, source: 'import', watched_at: '2020-01-01 00:00:00' }] }))
    assert.ok(Math.abs(Number(ran()) - Date.now()) < 60_000)
    n = stub.calls.length
    assert.deepEqual([await runClean(), stub.calls.length - n, logged()], [[], 0, []])
    call('db:importData', JSON.stringify({ watch_event: [] })) // nothing imported: nothing changes
    now = Date.now() + 30 * DAY
  })
  await test('it holds for the servers it was switched on for: an address changed, added or removed → paused, reads as off, asks nothing, until switched on again', async () => {
    const saved = getAppState('home_server')!
    for (const change of [() => saveService(loadConfig(), 'radarr', { url: 'http://192.168.1.60:7878', key: KEY }), () => saveService(loadConfig(), 'radarr', { url: '' }), () => saveService(loadConfig(), 'sonarr', { url: 'http://192.168.1.50:8990', key: KEY })]) {
      change(); ctx.api.clear()
      const n = stub.calls.length
      assert.deepEqual([await run(), stub.calls.length - n], [[], 0])
      const v = await ipc('server:clean')
      assert.deepEqual([v.settings.on, v.paused, v.nextRun], [false, true, null])
      setAppState('home_server', saved)
      assert.deepEqual([(await ipc('server:clean')).settings.on, (await ipc('server:clean')).paused], [true, false]) // the same servers again: as it was
    }
    // Switched on again for the new address: a new yes, and a new day to wait.
    saveService(loadConfig(), 'radarr', { url: 'http://192.168.1.60:7878', key: KEY })
    const v = await ipc('server:setClean', { on: true, days: 14, keepScored: true })
    assert.deepEqual([v.settings.on, v.paused, state().for.radarr, ran()], [true, false, 'http://192.168.1.60:7878', String(now)])
    setAppState('home_server', saved); ctx.api.clear()
    assert.equal((await ipc('server:clean')).paused, true)
    await ipc('server:setClean', { on: true, days: 14, keepScored: true })
  })
  await test('the delete of a run checks it is what the rule judged: another series / movie id on the server, or a title matched differently since, is refused and not logged', async () => {
    setAppState('server_clean_log', '[]'); ctx.api.clear()
    // Between judging and deleting the server's items change id (deleted and added again): the listing said 13 / 3 / 12.
    const lists = routes['GET /api/v3/series'], movies = routes['GET /api/v3/movie']
    routes['GET /api/v3/series'] = ({ url }: any) => url.searchParams.get('tvdbId') ? seriesList.filter(s => String(s.tvdbId) === url.searchParams.get('tvdbId')).map(s => ({ ...s, id: s.id + 100 })) : seriesList
    routes['GET /api/v3/movie'] = ({ url }: any) => url.searchParams.get('tmdbId') ? movieList.map(m => ({ ...m, id: 31 })) : movieList
    let n = stub.calls.length
    assert.deepEqual([await run(), writes(n), logged(), ran()], [[], [], [], String(now)])
    routes['GET /api/v3/series'] = lists; routes['GET /api/v3/movie'] = movies
    // An entry whose SAVED match (it came with a backup file, say) is season 1 of the series, fully watched — while
    // matching it again gives season 2. The rule judges by the saved match; the delete matches again and refuses.
    const ghost = call('db:upsertAnime', { anilist_id: 555020, title: 'Saved as season 1', episodes_total: 24, format: 'TV', airing_status: 'FINISHED' })
    const row = JSON.parse(call('db:exportData')).anime.find((a: any) => a.id === ghost)
    call('db:importData', JSON.stringify({ anime: [{ ...row, tvdb_id: 377543, tvdb_season: 1 }] }))
    call('db:upsertLibraryEntry', { anime_id: ghost, my_status: 'completed', progress: 24 })
    call('db:importData', JSON.stringify({ watch_event: Array.from({ length: 24 }, (_, i) => ({ anime_id: ghost, episode: i + 1, source: 'in-app', watched_at: new Date(Date.now() - 5 * DAY).toISOString() })) }))
    const mappings = routes['GET /mappings'] as any
    routes['GET /mappings'] = (q: any) => q.url.searchParams.get('anilist_id') === '555020' ? { episodes: Object.fromEntries(Array.from({ length: 24 }, (_, i) => [String(i + 1), { seasonNumber: 2, episodeNumber: i + 1 }])), mappings: { thetvdb_id: 377543 } } : mappings(q)
    seriesList = [JJK()]; movieList = []; ctx.api.clear()
    assert.deepEqual((await ipc('server:clean')).preview.map((p: any) => `${p.title} · ${p.what}`).sort(), ['Jujutsu Kaisen 2nd Season · Season 2', 'Saved as season 1 · Season 1'])
    n = stub.calls.length
    assert.deepEqual((await run()).map(r => `${r.title} · ${r.what}`), ['Jujutsu Kaisen · Season 2']) // the other entry's own season: fine. Season 1: refused
    assert.ok(since(n).filter(c => c.key === 'DELETE /api/v3/episodefile/bulk').every(c => c.body.episodeFileIds.every((id: number) => id > 12200)))
    assert.deepEqual(logged().map((l: any) => l.what), ['Season 2'])
    call('db:deleteLibraryEntry', ghost)
    routes['GET /mappings'] = mappings
    seriesList = [SEV(), JJK()]; movieList = [FIGHT()]
  })
  await test('a download queue too long to read in full is "not known": nothing is removed that run', async () => {
    const queue = routes['GET /api/v3/queue']
    routes['GET /api/v3/queue'] = ({ url }: any) => url.port === '7878' ? { records: [], totalRecords: 0 } : { totalRecords: 201, records: Array.from({ length: 200 }, (_, i) => ({ id: 1000 + i, seriesId: 999, seasonNumber: 1, size: 1, sizeleft: 1, status: 'queued' })) }
    ctx.api.clear()
    const n = stub.calls.length
    assert.deepEqual([await run(), writes(n), ran()], [[], [], '0'])
    assert.deepEqual((await ipc('server:clean')).preview.map((p: any) => p.title), ['Fight Club']) // Radarr's queue is known; nothing of Sonarr's is offered
    routes['GET /api/v3/queue'] = queue; ctx.api.clear()
  })
  await test('a server that does not answer: nothing is removed anywhere, the run is not counted, and it is tried again an hour later at the earliest', async () => {
    setAppState('server_clean_log', '[]'); ctx.api.clear()
    const series = routes['GET /api/v3/series']
    routes['GET /api/v3/series'] = 'throw'
    let n = stub.calls.length
    assert.deepEqual([await run(), writes(n), ran(), logged()], [[], [], '0', []]) // Radarr answered, but the run is not a whole one
    assert.ok(stub.calls.length > n)
    n = stub.calls.length; now += 3_600_000 - 1
    assert.deepEqual([await runClean(), stub.calls.length - n], [[], 0]) // within the hour: the dead server is not asked again
    now += 1
    assert.deepEqual([await runClean(), stub.calls.length > n, writes(n), ran()], [[], true, [], '0']) // an hour later: asked again, still down
    routes['GET /api/v3/series'] = series
    routes['GET /api/v3/queue'] = 500 // what is downloading is not known
    n = stub.calls.length
    assert.deepEqual([await run(), writes(n), ran()], [[], [], '0'])
    routes['GET /api/v3/queue'] = ({ url }: any) => ({ records: url.port === '7878' ? [] : sonarrQueue })
  })
  await test('a completed run is counted whatever it removed: nothing to remove; a delete that fails is not logged as one; a season left switched off with its files is logged as exactly that', async () => {
    const lists = [seriesList, movieList]
    seriesList = []; movieList = []
    assert.deepEqual([await run(), ran()], [[], String(now)])
    seriesList = lists[0]; movieList = lists[1]
    routes['DELETE /api/v3/movie/{id}'] = 500; routes['PUT /api/v3/series/{id}'] = 500
    setAppState('server_clean_log', '[]')
    assert.deepEqual([(await run()).length, logged(), ran()], [0, [], String(now)]) // nothing changed anywhere: nothing to tell
    routes['PUT /api/v3/series/{id}'] = ({ body }: any) => body; routes['DELETE /api/v3/episodefile/bulk'] = 500
    const told = await run()
    const left = (title: string, what: string) => ({ title, what: `${what} — files NOT deleted, no longer watched for`, size: 0, at: new Date(now).toISOString() })
    const byTitle = (l: any[]) => [...l].sort((a, b) => a.title.localeCompare(b.title))
    assert.deepEqual([byTitle(told), byTitle(logged()), ran()], [[left('Jujutsu Kaisen', 'Season 2'), left('Severance', 'Season 1')], [left('Jujutsu Kaisen', 'Season 2'), left('Severance', 'Season 1')], String(now)])
    routes['DELETE /api/v3/movie/{id}'] = ''; setAppState('server_clean_log', '[]')
    assert.deepEqual(byTitle(await run()).map(r => `${r.title} · ${r.what}`), ['Fight Club · Movie', 'Jujutsu Kaisen · Season 2 — files NOT deleted, no longer watched for', 'Severance · Season 1 — files NOT deleted, no longer watched for'])
    routes['DELETE /api/v3/episodefile/bulk'] = {}
  })
  await test('never more than a small batch per run, longest-watched first; the rest waits for the next run; the log keeps the last 50', async () => {
    const ids: number[] = []
    for (let i = 0; i < 8; i++) {
      const id = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 7000 + i, title: `Movie ${i}`, episodes_total: 1, airing_status: 'FINISHED' })
      call('db:upsertLibraryEntry', { anime_id: id, my_status: 'completed', progress: 1 })
      ids.push(id)
    }
    // Real watch times, written to the test database as a backup file would (db:addWatchEvent stamps "now" itself):
    // the later a movie was added, the longer ago it was watched — so the order is not the order of the ids.
    call('db:importData', JSON.stringify({ watch_event: ids.map((id, i) => ({ anime_id: id, episode: 1, source: 'in-app', watched_at: new Date(Date.now() - (i + 1) * DAY).toISOString() })) }))
    seriesList = []; movieList = ids.map((_, i) => ({ ...FIGHT(), id: 500 + i, tmdbId: 7000 + i, title: `Movie ${i}`, sizeOnDisk: GB }))
    setAppState('server_clean_log', JSON.stringify(Array.from({ length: 48 }, (_, i) => ({ title: `Old ${i}`, what: 'Movie', size: 1, at: ago(200) }))))
    ctx.api.clear()
    const view = await ipc('server:clean')
    assert.deepEqual([view.preview.map((p: any) => p.title), view.more], [['Movie 7', 'Movie 6', 'Movie 5', 'Movie 4', 'Movie 3'], 3])
    assert.deepEqual(view.preview.map((p: any) => Math.round((Date.now() - Date.parse(p.watchedAt)) / DAY)), [8, 7, 6, 5, 4])
    const n = stub.calls.length
    const removed = await run()
    assert.deepEqual([removed.length, CLEAN_BATCH, writes(n)], [5, 5, [507, 506, 505, 504, 503].map(id => `DELETE /api/v3/movie/${id}`)])
    assert.deepEqual([logged().length, logged()[0].title, logged()[4].title, logged()[5].title, logged().at(-1).title], [50, 'Movie 3', 'Movie 7', 'Old 0', 'Old 44'])
    // Two runs at once are one run.
    movieList = movieList.slice(0, 3); ctx.api.clear()
    const m = stub.calls.length
    const [a, b] = await (setAppState("server_clean_ran", "0"), Promise.all([runClean(), runClean()]))
    assert.deepEqual([a.length + b.length, writes(m).length], [3, 3])
  })
  await test('switched off again, or the servers removed: nothing more is asked', async () => {
    movieList = [FIGHT()]; ctx.api.clear()
    await ipc('server:setClean', { on: false, days: 14, keepScored: true })
    let n = stub.calls.length
    assert.deepEqual([await run(), stub.calls.length - n], [[], 0])
    await ipc('server:setClean', { on: true, days: 14, keepScored: true })
    const saved = getAppState('home_server')!
    setAppState('home_server', '{}')
    n = stub.calls.length
    assert.deepEqual([await run(), stub.calls.length - n, (await ipc('server:clean')).configured], [[], 0, false])
    setAppState('home_server', saved)
  })
  await test('the key never leaves the main process: not in any answer, not in any address or body', () => {
    assert.ok(sent.length > 100)
    assert.ok(!JSON.stringify(sent).includes(KEY))
    assert.ok(stub.calls.every(c => !c.url.includes(KEY) && !JSON.stringify(c.body ?? '').includes(KEY)))
    assert.ok(mapQueue({ records: [] }, 'sonarr').length === 0)
  })
  fs.rmSync(dir, { recursive: true, force: true })
}

async function main() {
  await pure()
  await handlers()
}

main().catch(e => { failed++; console.log(`  ✕ tests crashed\n      ${e?.stack ?? e}`) }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

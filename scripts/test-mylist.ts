// Tests for My List on the home server: which episodes to monitor next (the rolling rule), the place you are at, the
// anime-movie match, and list:add / list:remove / rolling against stubbed Sonarr / Radarr (no real server is contacted).
// Run: npm run test:mylist
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getAppState, initDatabase, registerAllHandlers, setAppState, setTvdbId } from '../electron/database'
import { loadConfig, patchService, pickAnimeMovie, registerServerHandlers, saveService } from '../electron/home-server'
import { listRow, statusChanged, upcomingByMonth } from '../src/lib/mylist'
import { appPosition, keptPosition, later, loadAdopted, loadFollowed, loadStopping, mapListEpisodes, nextEpisodes, playedPosition, registerListHandlers, type ListEp } from '../electron/server-list'

let passed = 0, failed = 0
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
}
const NOW = Date.parse('2026-12-15T12:00:00Z'), DAY = 86_400_000
const KEY = '0123456789abcdef0123456789abcdef'
/** Episodes [season, episode, aired days ago (negative = still to air, null = no date), hasFile?, monitored?] with ids season*100+episode. */
const eps = (list: [number, number, number | null, boolean?, boolean?][]): ListEp[] =>
  list.map(([season, episode, ago, hasFile = false, monitored = false]) => ({ id: season * 100 + episode, season, episode, hasFile, monitored, air: ago === null ? null : NOW - ago * DAY }))
const ids = (r: { monitor: number[] }) => r.monitor

async function pure() {
  console.log('\n[Which episodes next]')
  const show = eps([[0, 1, 400], [1, 1, 300], [1, 2, 293], [1, 3, 286], [2, 1, 30], [2, 2, 23], [2, 3, -7]])
  await test('nothing watched: the first two regular episodes (specials never count)', () => {
    assert.deepEqual(ids(nextEpisodes(show, null, NOW)), [101, 102])
  })
  await test('from where you are: after S01E01 → S01E02, S01E03', () => {
    assert.deepEqual(ids(nextEpisodes(show, { season: 1, episode: 1 }, NOW)), [102, 103])
  })
  await test('across a season boundary: after S01E02 → S01E03, S02E01; after S01E03 → S02E01, S02E02', () => {
    assert.deepEqual(ids(nextEpisodes(show, { season: 1, episode: 2 }, NOW)), [103, 201])
    assert.deepEqual(ids(nextEpisodes(show, { season: 1, episode: 3 }, NOW)), [201, 202])
  })
  await test('stops at the last aired episode: after S02E01 only S02E02 (S02E03 airs next week); after it nothing', () => {
    assert.deepEqual(ids(nextEpisodes(show, { season: 2, episode: 1 }, NOW)), [202])
    assert.deepEqual(ids(nextEpisodes(show, { season: 2, episode: 2 }, NOW)), [])
    // … and once it has aired it is picked up.
    assert.deepEqual(ids(nextEpisodes(show, { season: 2, episode: 2 }, NOW + 8 * DAY)), [203])
  })
  await test('an episode without an air date counts as not aired: nothing past it', () => {
    assert.deepEqual(ids(nextEpisodes(eps([[1, 1, 10], [1, 2, null], [1, 3, 5]]), { season: 1, episode: 1 }, NOW)), [])
  })
  await test('a gap in the numbering is skipped over (E03 missing → E02, E04)', () => {
    assert.deepEqual(ids(nextEpisodes(eps([[1, 1, 10], [1, 2, 9], [1, 4, 8], [1, 5, 7]]), { season: 1, episode: 1 }, NOW)), [102, 104])
  })
  await test('already downloaded or already monitored counts towards the two and is not asked again', () => {
    const r = nextEpisodes(eps([[1, 1, 10, true], [1, 2, 9, true], [1, 3, 8, false, true], [1, 4, 7]]), null, NOW)
    assert.deepEqual([r.window.map(e => e.id), r.monitor], [[101, 102], []])
    const r2 = nextEpisodes(eps([[1, 1, 10, true], [1, 2, 9, false, true], [1, 3, 8]]), { season: 1, episode: 1 }, NOW)
    assert.deepEqual([r2.window.map(e => e.id), r2.monitor], [[102, 103], [103]])
  })
  await test('unsorted input, and a third ahead only with ahead = 3', () => {
    assert.deepEqual(ids(nextEpisodes([...show].reverse(), null, NOW, 3)), [101, 102, 103])
  })
  await test('an anime entry stops at its own last episode (`until`): the sequel season is not fetched', () => {
    assert.deepEqual(ids(nextEpisodes(show, { season: 1, episode: 2 }, NOW, 2, { season: 1, episode: 3 })), [103])
    assert.deepEqual(ids(nextEpisodes(show, { season: 1, episode: 3 }, NOW, 2, { season: 1, episode: 3 })), [])
  })
  await test('Sonarr\'s episode list is read field by field; broken entries are left out', () => {
    assert.deepEqual(mapListEpisodes([
      { id: 5, seasonNumber: 1, episodeNumber: 2, hasFile: true, monitored: true, airDateUtc: '2026-01-01T00:00:00Z' },
      { id: 6, seasonNumber: 1, episodeNumber: 3, hasFile: 'yes', airDateUtc: 'soon' }, { id: 'x', seasonNumber: 1, episodeNumber: 1 }, null,
    ]), [{ id: 5, season: 1, episode: 2, hasFile: true, monitored: true, air: Date.parse('2026-01-01T00:00:00Z') }, { id: 6, season: 1, episode: 3, hasFile: false, monitored: false, air: null }])
    assert.deepEqual(mapListEpisodes('nope'), [])
  })

  console.log('\n[Where you are]')
  const flat = [[1, 1], [1, 2], [2, 1], [2, 2]].map(([season, episode], i) => ({ season, episode, number: i + 1 })) as any
  await test('a TV show: progress counts across seasons; 0 = from the start; seasons not loaded = unknown (nothing fetched)', () => {
    assert.deepEqual(appPosition({ media_type: 'tv' }, 3, flat, null), { season: 2, episode: 1 })
    assert.equal(appPosition({ media_type: 'tv' }, 0, flat, null), null)
    assert.equal(appPosition({ media_type: 'tv' }, 3, [], null), undefined)
  })
  await test('an anime entry through its mapping: at E40 the place is the mapped episode; not started = just before its first', () => {
    const map = { tvdb: 1, season: null, eps: new Map(Array.from({ length: 50 }, (_, i) => [i + 1, i < 24 ? { season: 1, episode: i + 1 } : { season: 2, episode: i - 23 }])) }
    assert.deepEqual(appPosition({ media_type: 'anime' }, 40, [], map), { season: 2, episode: 16 })
    const part2 = { tvdb: 1, season: 4, eps: new Map([[1, { season: 4, episode: 17 }], [2, { season: 4, episode: 18 }]]) }
    assert.deepEqual(appPosition({ media_type: 'anime' }, 0, [], part2), { season: 4, episode: 16 })
    assert.equal(appPosition({ media_type: 'anime' }, 9, [], part2), undefined) // past the entry's mapped episodes
    assert.equal(appPosition({ media_type: 'anime' }, 7, [], null), undefined) // no mapping: nothing guessed
  })
  await test('Jellyfin: the last played episode (a two-episode file counts to its end); the later of the two places wins', () => {
    const jf = [{ season: 1, episode: 1, end: 1, played: true }, { season: 1, episode: 2, end: 3, played: true }, { season: 1, episode: 4, end: 4, played: false }, { season: 0, episode: 9, end: 9, played: true }]
    assert.deepEqual(playedPosition(jf), { season: 1, episode: 3 })
    assert.equal(playedPosition([]), null)
    assert.deepEqual(later({ season: 1, episode: 5 }, { season: 1, episode: 3 }), { season: 1, episode: 5 })
    assert.deepEqual(later(null, { season: 2, episode: 1 }), { season: 2, episode: 1 })
    assert.deepEqual(later({ season: 1, episode: 9 }, { season: 2, episode: 1 }), { season: 2, episode: 1 })
  })

  console.log('\n[Anime movie → TMDB]')
  const row = { title: 'Kimi no Na wa.', title_en: 'Your Name.', title_jp: '君の名は。', season_year: 2016 }
  await test('one movie with the same title and year → its id; two candidates or a far year → none', () => {
    const hit = { media_type: 'movie', tmdb_id: 372058, title: 'Your Name.', title_jp: '君の名は。', season_year: 2016 }
    assert.equal(pickAnimeMovie(row, [hit, { media_type: 'movie', tmdb_id: 9, title: 'Your Name Is', season_year: 2016 }]), 372058)
    assert.equal(pickAnimeMovie(row, [{ ...hit, title: 'Kimi no na wa', title_jp: null }]), 372058) // punctuation and case
    assert.equal(pickAnimeMovie(row, [hit, { ...hit, tmdb_id: 77 }]), null)
    assert.equal(pickAnimeMovie(row, [{ ...hit, season_year: 2030 }]), null)
    assert.equal(pickAnimeMovie(row, [{ ...hit, media_type: 'tv' }]), null)
  })

  console.log('\n[My List page and Coming soon (renderer)]')
  await test('rows: downloading first, then coming soon, continue watching, ready, asked for (no file yet) = downloading, else not on the server', () => {
    const e = (my_status: string, progress = 0) => ({ my_status, progress }) as any
    const on = (o: object = {}) => ({ service: 'sonarr', state: 'present', have: 0, downloading: null, ...o }) as any
    assert.equal(listRow({ airing_status: 'RELEASING', entry: e('watching', 3) }, on({ have: 3, downloading: 40 })), 'downloading')
    assert.equal(listRow({ airing_status: 'NOT_YET_RELEASED', entry: e('plan_to_watch') }, undefined), 'soon')
    assert.equal(listRow({ airing_status: 'RELEASING', entry: e('watching', 3) }, on({ have: 5 })), 'continue')
    assert.equal(listRow({ airing_status: 'FINISHED', entry: e('plan_to_watch') }, on({ have: 1 })), 'ready')
    assert.equal(listRow({ airing_status: 'FINISHED', entry: e('plan_to_watch') }, on()), 'downloading')
    // An entry from before 0.9 that the server does not have: "Not on the server yet" (Get it), never asked for by itself.
    assert.equal(listRow({ airing_status: 'FINISHED', entry: e('plan_to_watch') }, undefined), 'absent')
    // The server did not answer: never "Not on the server yet".
    assert.equal(listRow({ airing_status: 'FINISHED', entry: e('plan_to_watch') }, { service: 'sonarr', state: 'error' } as any), 'unknown')
  })
  await test('coming soon: Tamil + English merged once, past dates and other languages left out, by date, by month; filter chips', () => {
    const m = (tmdb_id: number, release_date: string | null, original_language: string) => ({ tmdb_id, release_date, original_language, title: String(tmdb_id) }) as any
    const items = [m(1, '2027-01-10', 'en'), m(2, '2026-12-20', 'ta'), m(3, '2026-12-16', 'en'), m(1, '2027-01-10', 'en'), m(4, '2026-12-01', 'en'), m(5, '2026-12-30', 'hi'), m(6, null, 'ta')]
    const view = (f: any) => upcomingByMonth(items, f, '2026-12-15').map(([k, l]) => `${k}:${l.map(x => x.tmdb_id)}`)
    assert.deepEqual(view('all'), ['2026-12:3,2', '2027-01:1'])
    assert.deepEqual(view('ta'), ['2026-12:2'])
    assert.deepEqual(view('en'), ['2026-12:3', '2027-01:1'])
  })
  await test('a status change by hand: into My List asks the server once; out of it stops (Completed quietly, Drop / removed with the question); in-list moves ask nothing', async () => {
    const asked: string[] = [], events: string[] = []
    ;(globalThis as any).window = {
      api: { server: { listAdd: async (id: number) => { asked.push(`add ${id}`); return { ok: true, server: true, message: 'm' } }, listRemove: async (id: number) => { asked.push(`remove ${id}`); return { ok: true, onServer: false, message: 'r' } }, config: async () => null } },
      dispatchEvent: (e: any) => { events.push(e.type); e.detail?.done?.(); return true },
      CustomEvent: undefined,
    }
    ;(globalThis as any).CustomEvent ??= class { constructor(public type: string, o: any) { (this as any).detail = o?.detail } }
    ;(globalThis as any).Event ??= class { constructor(public type: string) {} }
    const toasts: string[] = []
    await statusChanged(1, null, 'plan_to_watch', t => toasts.push(t))
    await statusChanged(1, 'plan_to_watch', 'watching', t => toasts.push(t))
    await statusChanged(1, 'watching', 'completed', t => toasts.push(t))
    await statusChanged(2, 'watching', 'dropped', t => toasts.push(t))
    await statusChanged(3, 'completed', 'on_hold', t => toasts.push(t))
    assert.deepEqual(asked, ['add 1', 'remove 1'])
    assert.deepEqual(toasts, ['m'])
    assert.ok(events.includes('mylist:remove'))
  })
}

// ---------------------------------------------------------------- handlers against stubbed servers

type Route = unknown | ((req: { url: URL; body: any }) => unknown)
function stubFetch(routes: Record<string, Route>) {
  const calls: { method: string; path: string; body: any }[] = []
  const fetch = async (url: string, init: any) => {
    const u = new URL(url), body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ method: init.method ?? 'GET', path: u.pathname, body })
    let r = routes[`${init.method ?? 'GET'} ${u.pathname}`] ?? routes[`${init.method ?? 'GET'} ${u.pathname.replace(/\/\d+$/, '/{id}')}`]
    if (typeof r === 'function') r = (r as any)({ url: u, body })
    if (r === '') return new Response('', { status: 200 })
    if (r === undefined) return new Response('{}', { status: 404 })
    if (typeof r === 'number') return new Response('{}', { status: r })
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  return { fetch, calls }
}

async function handlers() {
  const wasm = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  await initDatabase(wasm, path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'home-media-mylist-')), 'senpai.db'))
  const db: Record<string, (...a: any[]) => any> = {}
  registerAllHandlers({ handle: (name: string, fn: any) => { db[name] = fn } } as any)
  const call = (name: string, ...args: any[]) => db[name](null, ...args)
  const listed = (id: number, progress = 0) => call('db:upsertLibraryEntry', { anime_id: id, my_status: progress ? 'watching' : 'plan_to_watch', progress })

  const tv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 95396, title: 'Severance', episodes_total: 6, airing_status: 'RELEASING' })
  setAppState('tmdb_tv_95396', JSON.stringify({ seasons: [[1, 3], [2, 3]].map(([s, n]) => ({ season: s, episodes: Array.from({ length: n }, (_, i) => ({ episode: i + 1 })) })) }))
  setAppState('tmdb_tv_1399', JSON.stringify({ seasons: [{ season: 1, episodes: [1, 2, 3].map(episode => ({ episode })) }] }))
  const anime = call('db:upsertAnime', { anilist_id: 21, title: 'One Piece', episodes_total: null, format: 'TV', airing_status: 'RELEASING' })
  const movie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 550, title: 'Fight Club', episodes_total: 1, airing_status: 'FINISHED' })
  const soon = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 1100, title: 'Not out yet', episodes_total: 1, airing_status: 'NOT_YET_RELEASED' })
  const lone = call('db:upsertAnime', { anilist_id: 99001, title: 'Nowhere Film', season_year: 2020, episodes_total: 1, format: 'MOVIE' })
  const film = call('db:upsertAnime', { anilist_id: 21519, title: 'Kimi no Na wa.', title_en: 'Your Name.', season_year: 2016, episodes_total: 1, format: 'MOVIE' })

  // Stub state.
  const AIRED = '2026-01-01T00:00:00Z', NEXT_WEEK = new Date(NOW + 7 * DAY).toISOString()
  type Ep = { id: number; seriesId: number; seasonNumber: number; episodeNumber: number; hasFile: boolean; monitored: boolean; airDateUtc: string }
  const series: any[] = [], movies: any[] = [], episodes: Ep[] = []
  let failMonitor = false
  const lookups: Record<number, any> = {
    371980: { title: 'Severance', tvdbId: 371980, seasons: [{ seasonNumber: 0, monitored: true }, { seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }] },
    81797: { title: 'One Piece', tvdbId: 81797, seasons: [{ seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }] },
  }
  const epList: Record<number, [number, number, string][]> = {
    371980: [[0, 1, AIRED], [1, 1, AIRED], [1, 2, AIRED], [1, 3, AIRED], [2, 1, AIRED], [2, 2, AIRED], [2, 3, NEXT_WEEK]],
    81797: Array.from({ length: 45 }, (_, i): [number, number, string] => i < 24 ? [1, i + 1, AIRED] : [2, i - 23, AIRED]),
    121361: [[1, 1, AIRED], [1, 2, AIRED], [1, 3, AIRED]],
  }
  const routes: Record<string, Route> = {
    'GET /api/v3/series': ({ url }: any) => series.filter(s => String(s.tvdbId) === url.searchParams.get('tvdbId')),
    'GET /api/v3/series/lookup': ({ url }: any) => [lookups[Number(url.searchParams.get('term').slice(5))]].filter(Boolean),
    'POST /api/v3/series': ({ body }: any) => {
      const s = { ...body, id: series.length + 1 }
      series.push(s)
      for (const [seasonNumber, episodeNumber, airDateUtc] of epList[s.tvdbId]) episodes.push({ id: s.id * 1000 + seasonNumber * 100 + episodeNumber, seriesId: s.id, seasonNumber, episodeNumber, hasFile: false, monitored: false, airDateUtc })
      return s
    },
    'PUT /api/v3/series/{id}': ({ body }: any) => { Object.assign(series.find(s => s.id === body.id), body); return body },
    'GET /api/v3/episode': ({ url }: any) => episodes.filter(e => String(e.seriesId) === url.searchParams.get('seriesId')),
    'PUT /api/v3/episode/monitor': ({ body }: any) => {
      if (failMonitor) return 500; for (const e of episodes) if (body.episodeIds.includes(e.id)) e.monitored = body.monitored; return '' },
    'POST /api/v3/command': ({ body }: any) => ({ id: 1, name: body.name }),
    'GET /api/v3/movie': ({ url }: any) => movies.filter(m => String(m.tmdbId) === url.searchParams.get('tmdbId')),
    'GET /api/v3/movie/lookup/tmdb': ({ url }: any) => ({ tmdbId: Number(url.searchParams.get('tmdbId')), title: `Movie ${url.searchParams.get('tmdbId')}` }),
    'POST /api/v3/movie': ({ body }: any) => { const m = { ...body, id: movies.length + 1, hasFile: false }; movies.push(m); return m },
    'PUT /api/v3/movie/{id}': ({ body }: any) => { Object.assign(movies.find(m => m.id === body.id), body); return body },
    'GET /mappings': ({ url }: any) => url.searchParams.get('anilist_id') === '21'
      ? { episodes: Object.fromEntries(Array.from({ length: 45 }, (_, i) => [String(i + 1), i < 24 ? { seasonNumber: 1, episodeNumber: i + 1 } : { seasonNumber: 2, episodeNumber: i - 23 }])), mappings: { thetvdb_id: 81797 } }
      : undefined,
  }
  const stub = stubFetch(routes)
  const h: Record<string, (...a: any[]) => any> = {}
  const handle = (c: string, fn: any) => { h[c] = fn }
  const search = async (q: string) => ({ items: /your name|kimi/i.test(q) ? [{ media_type: 'movie', tmdb_id: 372058, title: 'Your Name.', title_jp: '君の名は。', season_year: 2016 }] : [], hasNext: false })
  const ctx = registerServerHandlers({ tvdbId: async (id: number) => id === 95396 ? 371980 : id === 1399 ? 121361 : null, search: search as any }, () => {}, { handle, fetch: stub.fetch })
  let played: { season: number; episode: number; end: number; played: boolean }[] = []
  const pending: (() => unknown)[] = []
  const { roll, rollAll } = registerListHandlers(ctx, { handle, now: () => NOW, later: fn => { pending.push(fn) }, jellyfin: async () => played.length ? played as any : null })
  const flush = async () => { while (pending.length) await pending.shift()!() }
  const ipc = (name: string, ...args: any[]) => h[name](null, ...args)
  const mark = () => stub.calls.length
  const writes = (n: number) => stub.calls.slice(n).filter(c => c.method !== 'GET').map(c => `${c.method} ${c.path}${c.body?.episodeIds ? ` ${c.body.name ?? (c.body.monitored ? 'on' : 'off')} [${c.body.episodeIds}]` : ''}`)
  const monitored = (seriesId: number) => episodes.filter(e => e.seriesId === seriesId && e.monitored).map(e => `S${e.seasonNumber}E${e.episodeNumber}`)

  console.log('\n[My List without a server]')
  await test('only listed, with the one-line hint; nothing is asked', async () => {
    listed(tv)
    const n = mark(), r = await ipc('list:add', tv)
    assert.deepEqual([r.ok, r.server], [true, false])
    assert.match(r.message, /Set up your home server/)
    assert.equal(stub.calls.length, n)
    assert.deepEqual((await ipc('list:remove', tv)).onServer, false)
  })

  saveService(loadConfig(), 'sonarr', { url: 'http://192.168.1.50:8989', key: KEY }); saveService(loadConfig(), 'radarr', { url: 'http://192.168.1.50:7878', key: KEY })
  patchService('sonarr', { root: '/tv', rootAnime: '/anime', profile: 4 }); patchService('radarr', { root: '/movies', profile: 6 })

  console.log('\n[Adding]')
  await test('a TV show: added with nothing monitored or searched, then S01E01 + S01E02 monitored and searched', async () => {
    const n = mark(), r = await ipc('list:add', tv)
    assert.equal(r.ok, true, r.message)
    const add = stub.calls.slice(n).find(c => c.method === 'POST' && c.path === '/api/v3/series')!.body
    assert.deepEqual([add.seriesType, add.monitored, add.monitorNewItems, add.addOptions.monitor, add.addOptions.searchForMissingEpisodes, add.seasons.map((s: any) => s.monitored)], ['standard', true, 'none', 'none', false, [false, false, false]])
    assert.deepEqual(writes(n).slice(1), ['PUT /api/v3/episode/monitor on [1101,1102]', 'POST /api/v3/command EpisodeSearch [1101,1102]'])
    assert.match(r.message, /S01E01 and S01E02/)
    assert.deepEqual(loadFollowed(), [tv])
  })
  await test('watching an episode in Home Media (progress) monitors the next one: E01 watched → S01E03', async () => {
    const n = mark()
    listed(tv, 1)
    await flush()
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor on [1103]', 'POST /api/v3/command EpisodeSearch [1103]'])
    assert.deepEqual(monitored(1), ['S1E1', 'S1E2', 'S1E3'])
  })
  await test('watched on the TV (Jellyfin played flag up to S01E03): S02E01 + S02E02, across the season boundary', async () => {
    played = [{ season: 1, episode: 1, end: 1, played: true }, { season: 1, episode: 2, end: 2, played: true }, { season: 1, episode: 3, end: 3, played: true }]
    const n = mark()
    await ipc('list:add', tv) // also the timer's step: same rule
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor on [1201,1202]', 'POST /api/v3/command EpisodeSearch [1201,1202]'])
    played = []
  })
  await test('at the last aired episode nothing more is asked; specials are never asked for', async () => {
    listed(tv, 5)
    const n = mark()
    await flush()
    assert.deepEqual(writes(n), [])
    assert.ok(!monitored(1).includes('S0E1'))
  })
  await test('an anime already at E40: added as an anime series, E41 and E42 (S02E17, S02E18) monitored', async () => {
    listed(anime, 40)
    const n = mark(), r = await ipc('list:add', anime)
    assert.equal(r.ok, true, r.message)
    const add = stub.calls.slice(n).find(c => c.method === 'POST' && c.path === '/api/v3/series')!.body
    assert.deepEqual([add.seriesType, add.rootFolderPath], ['anime', '/anime'])
    assert.deepEqual(monitored(2), ['S2E17', 'S2E18'])
    assert.match(r.message, /S02E17 and S02E18/)
  })
  await test('a released movie goes to Radarr at once; one not out yet is watched for, with the notification message', async () => {
    listed(movie); listed(soon)
    let n = mark(), r = await ipc('list:add', movie)
    assert.deepEqual(writes(n), ['POST /api/v3/movie'])
    assert.equal(stub.calls.slice(n).find(c => c.method === 'POST')!.body.minimumAvailability, 'released')
    assert.match(r.message, /getting it now/)
    r = await ipc('list:add', soon)
    assert.match(r.message, /when it is out/)
    n = mark(); r = await ipc('list:add', movie)
    assert.deepEqual([writes(n), /already/.test(r.message)], [[], true])
  })
  await test('an anime movie found on TMDB by title and year goes to Radarr as that movie', async () => {
    listed(film)
    const n = mark(), r = await ipc('list:add', film)
    assert.equal(r.ok, true, r.message)
    assert.deepEqual(writes(n), ['POST /api/v3/movie'])
    assert.equal(stub.calls.slice(n).find(c => c.path === '/api/v3/movie/lookup/tmdb') !== undefined, true)
    assert.equal(JSON.parse(getAppState('anime_movie_tmdb')!)[film], 372058)
    assert.equal((await ipc('server:status', film)).service, 'radarr')
  })

  await test('an anime movie TMDB does not know: listed only, nothing asked, and its status does not offer a download', async () => {
    listed(lone)
    const n = mark(), r = await ipc('list:add', lone)
    assert.deepEqual([r.ok, r.server, writes(n)], [true, false, []])
    assert.match(r.message, /cannot be sent to Radarr/)
    const st = await ipc('server:status', lone)
    assert.deepEqual([st.service, st.state === 'unmatched' || st.state === 'off'], ['radarr', true])
  })
  await test('two adds of the same title at once: one request to the server, both get the same answer', async () => {
    const twin = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix', episodes_total: 1, airing_status: 'FINISHED' })
    listed(twin)
    const n = mark(), [a, b] = await Promise.all([ipc('list:add', twin), ipc('list:add', twin)])
    assert.deepEqual([writes(n), a === b], [['POST /api/v3/movie'], true])
  })

  console.log('\n[Removing]')
  await test('a TV show: monitored episodes without a file and the series are switched off; the answer says it is on the server', async () => {
    episodes.find(e => e.id === 1101)!.hasFile = true
    const n = mark(), r = await ipc('list:remove', tv)
    assert.deepEqual([r.ok, r.onServer, r.service], [true, true, 'sonarr'])
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor off [1102,1103,1201,1202]', 'PUT /api/v3/series/1'])
    assert.equal(series[0].monitored, false)
    assert.deepEqual(monitored(1), ['S1E1']) // the downloaded one is left as it is
    assert.ok(!loadFollowed().includes(tv))
    // No longer followed: watching does not ask for more.
    const m = mark(); listed(tv, 2); await flush()
    assert.deepEqual(writes(m), [])
  })
  await test('a movie: Radarr stops looking for it', async () => {
    const n = mark(), r = await ipc('list:remove', soon)
    assert.deepEqual([r.onServer, writes(n)], [true, ['PUT /api/v3/movie/2']])
    assert.equal(movies[1].monitored, false)
  })
  await test('an anime movie on Radarr (matched on TMDB): Radarr stops looking for it', async () => {
    const at = movies.find(m => m.tmdbId === 372058)!
    const n = mark(), r = await ipc('list:remove', film)
    assert.deepEqual([r.onServer, r.service, writes(n), at.monitored], [true, 'radarr', [`PUT /api/v3/movie/${at.id}`], false])
  })
  await test('the server not answering while removing: kept as "stopping", nothing new asked meanwhile, retried until it goes through', async () => {
    failMonitor = true
    let n = mark()
    const r = await ipc('list:remove', anime)
    assert.equal(r.ok, false)
    assert.match(r.message, /keeps trying/)
    assert.deepEqual([loadStopping(), loadFollowed().includes(anime)], [[anime], false])
    listed(anime, 41); await flush() // watched another: not followed any more, nothing asked
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor off [2217,2218]'])
    n = mark(); await rollAll() // still failing: still stopping
    assert.deepEqual([writes(n), loadStopping()], [['PUT /api/v3/episode/monitor off [2217,2218]'], [anime]])
    failMonitor = false
    n = mark(); await rollAll()
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor off [2217,2218]', 'PUT /api/v3/series/2'])
    assert.deepEqual([loadStopping(), monitored(2)], [[], []])
    n = mark(); await rollAll()
    assert.deepEqual(writes(n).filter(w => w.includes('/series/2') || w.includes('2217')), [])
  })
  await test('a title My List never asked for (in the library from before, on the server already): nothing is switched off', async () => {
    const old = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 680, title: 'Pulp Fiction', episodes_total: 1, airing_status: 'FINISHED' })
    movies.push({ id: 99, tmdbId: 680, title: 'Pulp Fiction', monitored: true, hasFile: true, minimumAvailability: 'released' })
    listed(old)
    const n = mark(), r = await ipc('list:remove', old)
    assert.deepEqual([r.ok, r.onServer, writes(n), stub.calls.length - n, movies.at(-1).monitored], [true, false, [], 0, true])
  })
  await test('removed with no server for it: dropped at once, nothing kept to retry', async () => {
    const r = await ipc('list:remove', 999999)
    assert.deepEqual([r.ok, r.onServer, loadStopping()], [true, false, []])
  })
  await test('a movie added again after removing (unmonitored in Radarr): monitored again, keeping the rest of it, and searched for', async () => {
    const n = mark(), r = await ipc('list:add', soon)
    assert.equal(r.ok, true, r.message)
    assert.deepEqual(writes(n), ['PUT /api/v3/movie/2', 'POST /api/v3/command'])
    const put = stub.calls.slice(n).find(c => c.method === 'PUT')!.body
    assert.deepEqual([put.monitored, put.minimumAvailability, put.rootFolderPath, movies[1].monitored], [true, 'released', '/movies', true])
    assert.deepEqual(stub.calls.slice(n).find(c => c.method === 'POST')!.body, { name: 'MoviesSearch', movieIds: [2] })
  })
  await test('added again: the series is switched on again and the next episodes are asked for', async () => {
    const n = mark(), r = await ipc('list:add', tv)
    assert.equal(r.ok, true, r.message)
    assert.deepEqual(writes(n), ['PUT /api/v3/series/1', 'PUT /api/v3/episode/monitor on [1103,1201]', 'POST /api/v3/command EpisodeSearch [1103,1201]'])
  })

  console.log('\n[Fixes 0.11.1]')
  await test('rolling only moves forward: progress lowered (or an episode gone from Jellyfin) does not fetch earlier episodes again', async () => {
    assert.deepEqual(keptPosition(tv), { season: 1, episode: 2, rw: 0 })
    listed(tv, 3); await flush()
    assert.deepEqual(keptPosition(tv), { season: 1, episode: 3, rw: 0 })
    for (const e of episodes.filter(e => e.seriesId === 1)) e.monitored = false
    const n = mark(); listed(tv, 1); await flush()
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor on [1201,1202]', 'POST /api/v3/command EpisodeSearch [1201,1202]'])
  })
  await test('a rewatch (Watching again from 0): Jellyfin\'s played flags and the furthest place are from the first time round — fetched from S01E01', async () => {
    played = [1, 2, 3].map(e => ({ season: 1, episode: e, end: e, played: true }))
    const n = mark()
    call('db:upsertLibraryEntry', { anime_id: tv, my_status: 'watching', progress: 0, rewatch_count: 1 })
    await flush()
    assert.deepEqual(writes(n), ['PUT /api/v3/episode/monitor on [1102]', 'POST /api/v3/command EpisodeSearch [1102]']) // S01E01 has its file
    played = []
  })
  await test('one step per title at a time: two at once ask the server once', async () => {
    const n = mark(), [a, b] = await Promise.all([roll(tv), roll(tv)])
    assert.deepEqual([[a, b].filter(x => x === null).length, stub.calls.slice(n).filter(c => c.path === '/api/v3/episode').length], [1, 1])
  })
  await test('a series Sonarr already monitored before My List: rolled while listed, but removing it switches nothing off', async () => {
    const got = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 1399, title: 'Game of Thrones', episodes_total: 3, airing_status: 'FINISHED' })
    ;(routes['POST /api/v3/series'] as any)({ body: { title: 'Game of Thrones', tvdbId: 121361, monitored: true, seasons: [{ seasonNumber: 1, monitored: true }] } })
    listed(got)
    assert.equal((await ipc('list:add', got)).ok, true)
    assert.deepEqual([loadFollowed().includes(got), loadAdopted()], [true, [got]])
    const n = mark(), r = await ipc('list:remove', got)
    assert.deepEqual([r.onServer, writes(n), series.find(s => s.tvdbId === 121361).monitored, loadFollowed().includes(got), loadAdopted()], [false, [], true, false, []])
  })
  await test('a movie added again while its stop is still pending: followed again even though Radarr still monitors it', async () => {
    const m = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 604, title: 'Matrix Reloaded', episodes_total: 1, airing_status: 'FINISHED' })
    listed(m)
    await ipc('list:add', m)
    const put = routes['PUT /api/v3/movie/{id}']
    routes['PUT /api/v3/movie/{id}'] = 500
    assert.equal((await ipc('list:remove', m)).ok, false)
    routes['PUT /api/v3/movie/{id}'] = put
    listed(m)
    await ipc('list:add', m)
    assert.deepEqual([loadFollowed().includes(m), loadStopping().includes(m)], [true, false])
  })
  await test('an anime without ani.zip\'s mapping (only a saved TheTVDB season): nothing is guessed, no episode is monitored', async () => {
    const odd = call('db:upsertAnime', { anilist_id: 99002, title: 'Unmapped', episodes_total: 12, format: 'TV', airing_status: 'FINISHED' })
    setTvdbId(odd, 81797, 2)
    listed(odd, 3)
    const n = mark()
    await ipc('list:add', odd); await flush()
    assert.deepEqual(writes(n).filter(w => w.includes('episode/monitor')), [])
  })
}

;(async () => {
  await pure()
  await handlers()
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()

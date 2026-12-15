// Tests for the franchise tiles / collection pages: the definitions, ordering and filtering, what the main process
// accepts from the renderer, and merging a franchise's sources against a stubbed TMDB.
// Run: npm run test:collections
import assert from 'node:assert/strict'
import { FRANCHISES, finishedTitles, franchiseOf, mergeItems, sortCollection } from '../src/lib/collections'
import { onServerChanged, serverConfigChanged, serverFiles } from '../src/lib/server'
import { checkSources, createTmdb } from '../electron/tmdb'
import type { TmdbItem } from '../src/types'

let passed = 0, failed = 0
const queue: [string, () => Promise<void> | void][] = []
const test = (name: string, fn: () => Promise<void> | void) => queue.push([name, fn])
const section = (name: string) => queue.push([`\n${name}`, () => {}])
const item = (type: 'movie' | 'tv', id: number, release_date: string | null): TmdbItem => ({ id: 0, media_type: type, tmdb_id: id, title: `${type} ${id}`, release_date } as TmdbItem)
const keys = (list: TmdbItem[]) => list.map(m => `${m.media_type}:${m.tmdb_id}`)

section('[Definitions]')
test('the twelve franchises asked for, each with a unique slug, a picture and at least one source', () => {
  assert.deepEqual(FRANCHISES.map(f => f.slug), ['marvel', 'star-wars', 'pixar', 'disney', 'dc', 'wizarding-world', 'james-bond', 'fast-and-furious', 'ghibli', 'rajinikanth', 'vijay', 'lcu'])
  for (const f of FRANCHISES) {
    assert.match(f.art, /^(movie|tv):\d+$/, f.slug)
    assert.ok(f.sources.length, f.slug)
    assert.deepEqual(checkSources(f.sources), f.sources, `${f.slug}: every source passes the main process's check`)
    if (f.story) assert.equal(new Set(f.story).size, f.story.length, `${f.slug}: story order lists each title once`)
  }
  assert.equal(franchiseOf('lcu')?.name, 'Lokesh Cinematic Universe')
  assert.equal(franchiseOf('nope'), undefined)
  assert.equal(franchiseOf(undefined), undefined)
})

section('[Order and filter]')
const list = [item('movie', 3, '2012-05-04'), item('tv', 9, '2021-01-15'), item('movie', 1, '2008-05-02'), item('movie', 7, null), item('movie', 2, '2011-07-22')]
test('release order: oldest first, not-yet-dated last', () => assert.deepEqual(keys(sortCollection([...list], 'release')), ['movie:1', 'movie:2', 'movie:3', 'tv:9', 'movie:7']))
test('newest: not-yet-dated first, then newest to oldest', () => assert.deepEqual(keys(sortCollection([...list], 'newest')), ['movie:7', 'tv:9', 'movie:3', 'movie:2', 'movie:1']))
test('story order: the listed order, then the rest in release order', () =>
  assert.deepEqual(keys(sortCollection([...list], 'story', '', ['movie:2', 'tv:9', 'movie:1'])), ['movie:2', 'tv:9', 'movie:1', 'movie:3', 'movie:7']))
test('story order without a story is release order', () => assert.deepEqual(sortCollection([...list], 'story'), sortCollection([...list], 'release')))
test('filter: movies only / shows only; the input is not changed', () => {
  const copy = [...list]
  assert.deepEqual(keys(sortCollection(copy, 'release', 'tv')), ['tv:9'])
  assert.equal(sortCollection(copy, 'release', 'movie').length, 4)
  assert.deepEqual(copy, list)
})

section('[What the main process accepts]')
test('unknown kinds, junk ids and malformed title keys are dropped; sizes are capped', () => {
  assert.deepEqual(checkSources(null), [])
  assert.deepEqual(checkSources([{ kind: 'eval', ids: [1] }, { kind: 'company', ids: ['1', -2, 3.5, 0] }, { kind: 'ids', ids: ['movie:1/../x', 'person:5', 7] }]), [])
  assert.deepEqual(checkSources([{ kind: 'company', ids: [420, 'x'] }, { kind: 'ids', ids: ['tv:82856', 'movie:abc'] }]), [{ kind: 'company', ids: [420] }, { kind: 'ids', ids: ['tv:82856'] }])
  assert.equal(checkSources(Array.from({ length: 30 }, () => ({ kind: 'cast', ids: [1] }))).length, 10)
  assert.equal((checkSources([{ kind: 'cast', ids: Array.from({ length: 500 }, (_, i) => i + 1) }])[0].ids).length, 100)
})

section('[Merging against a stubbed TMDB]')
function stub(routes: Record<string, any>) {
  const calls: string[] = []
  const fetch = async (url: string) => {
    const u = new URL(url), r = routes[u.pathname.replace('/3', '')]
    calls.push(u.pathname.replace('/3', '') + '?' + [...u.searchParams].filter(([k]) => k !== 'api_key' && k !== 'language').map(([k, v]) => `${k}=${v}`).join('&'))
    const body = typeof r === 'function' ? r(u.searchParams) : r
    return body === 404 ? { ok: false, status: 404, json: async () => ({}) } : { ok: true, status: 200, json: async () => body }
  }
  return { calls, api: createTmdb({ fetch, key: () => 'k'.repeat(32) }) }
}
const movieRaw = (id: number, date: string, extra = {}) => ({ id, title: `M${id}`, release_date: date, poster_path: '/p.jpg', backdrop_path: '/b.jpg', genre_ids: [28], ...extra })
const keyed = (rows: { media_type: string; tmdb_id: number }[]) => rows.map(r => `${r.media_type}:${r.tmdb_id}`)
const sources: Parameters<ReturnType<typeof createTmdb>['collection']>[0] = [{ kind: 'ids', ids: ['movie:1', 'movie:404', 'tv:5'] }, { kind: 'collection', ids: [10] }, { kind: 'company', ids: [420, 2] }]
const franchise = () => stub({
  '/movie/1': { ...movieRaw(1, '2008-05-02'), genre_ids: undefined, genres: [{ id: 878, name: 'Science Fiction' }] },
  '/movie/404': 404,
  '/tv/5': { id: 5, name: 'Show 5', first_air_date: '2021-01-15', poster_path: '/p.jpg' },
  '/collection/10': { parts: [movieRaw(1, '2008-05-02'), movieRaw(2, '2011-07-22')] },
  // 3 pages of company movies (45 in all); page 1 repeats movie 2 from the collection.
  '/discover/movie': (q: URLSearchParams) => ({ page: Number(q.get('page')), total_pages: 3, total_results: 45,
    results: ({ 1: [movieRaw(2, '2011-07-22'), movieRaw(3, '2012-05-04')], 2: [movieRaw(4, '2013-01-01')], 3: [movieRaw(5, '2014-01-01')] } as any)[q.get('page')!] ?? [] }),
  '/discover/tv': { page: 1, total_pages: 1, total_results: 2, results: [{ id: 5, name: 'Show 5', first_air_date: '2021-01-15' }, { id: 6, name: 'Show 6', first_air_date: '2022-01-01' }] },
})
test('page 1: ids (full titles, genres kept) and collections whole, then page 1 of the company lists; each title once; a title TMDB no longer has is skipped', async () => {
  const { api } = franchise()
  const r = await api.collection(sources, 1)
  assert.deepEqual(keyed(r.items), ['movie:1', 'tv:5', 'movie:2', 'movie:3', 'tv:6'])
  assert.deepEqual(r.items[0].genre_ids, [878])
  assert.equal(r.hasNext, true)
  // Totals: TMDB's total_results plus the complete sources, less what page 1 shows they share (movie 2; show 5).
  assert.deepEqual(r.total, { movie: 45 - 1 + 2, tv: 2 - 1 + 1 })
})
test('later pages: only the next page of the paged lists; the last page says there is no more, and nothing past it is asked', async () => {
  const { api, calls } = franchise()
  const p2 = await api.collection(sources, 2)
  assert.deepEqual(keyed(p2.items), ['movie:4'])
  assert.equal(p2.hasNext, true)
  assert.ok(!calls.some(c => c.startsWith('/movie/') || c.startsWith('/collection/')), 'complete sources only on page 1')
  const p3 = await api.collection(sources, 3)
  assert.deepEqual(keyed(p3.items), ['movie:5'])
  assert.equal(p3.hasNext, false)
  assert.ok(!calls.some(c => c.includes('page=4')), 'stops at total_pages')
  assert.ok(!calls.some(c => c.startsWith('/discover/tv?') && /page=[23]/.test(c)), 'the one-page show list is not asked for more')
})
test('companies are joined with | (TMDB: | = either, , = all — checked live: DC ids 196 with |, 0 with ,); a vote floor; asked in the page order', async () => {
  const { api, calls } = franchise()
  await api.collection(sources, 1, 'release')
  assert.ok(calls.some(c => c.startsWith('/discover/movie?') && c.includes('with_companies=420|2') && c.includes('vote_count.gte=20') && c.includes('sort_by=primary_release_date.asc')))
  assert.ok(calls.some(c => c.startsWith('/discover/tv?') && c.includes('vote_count.gte=10') && c.includes('sort_by=first_air_date.asc')))
  await api.collection(sources, 1, 'newest')
  assert.ok(calls.some(c => c.includes('sort_by=primary_release_date.desc')))
})
test('only movies / only shows: the other kind is not asked for and not returned', async () => {
  const { api, calls } = franchise()
  const r = await api.collection(sources, 1, 'popular', 'tv')
  assert.ok(r.items.every(m => m.media_type === 'tv'))
  assert.ok(!calls.some(c => c.startsWith('/discover/movie')))
  assert.equal(r.total.movie, 0)
})
test("an actor: every role from combined_credits (one request), without playing themselves, cameos or talk / news / reality shows; a keyword has no vote floor", async () => {
  const credits = { cast: [
    movieRaw(8, '2019-10-24', { media_type: 'movie', character: 'Dilli' }),
    movieRaw(9, '2010-01-01', { media_type: 'movie', character: 'Himself (Special Appearance)' }),
    movieRaw(10, '2011-01-01', { media_type: 'movie', character: 'Cameo' }),
    { id: 11, name: 'Talk Show', media_type: 'tv', character: 'Guest', genre_ids: [10767] },
    { id: 12, name: 'Drama', media_type: 'tv', character: 'Lead', genre_ids: [18] },
    movieRaw(8, '2019-10-24', { media_type: 'movie', character: 'Dilli (young)' }), // a second role in the same film
    ...Array.from({ length: 60 }, (_, i) => movieRaw(100 + i, '2000-01-01', { media_type: 'movie', character: `Role ${i}` })), // more than one page's worth
  ] }
  const { api, calls } = stub({ '/person/91555/combined_credits': credits, '/discover/movie': { page: 1, total_pages: 1, total_results: 0, results: [] }, '/discover/tv': { page: 1, total_pages: 1, total_results: 0, results: [] } })
  const r = await api.collection([{ kind: 'cast', ids: [91555] }])
  assert.deepEqual(keyed(r.items).slice(0, 2), ['movie:8', 'tv:12'])
  assert.equal(r.items.length, 62)
  assert.equal(r.hasNext, false)
  assert.deepEqual(r.total, { movie: 61, tv: 1 })
  assert.equal(calls.length, 1)
  await api.collection([{ kind: 'keyword', ids: [352123] }])
  assert.ok(calls.some(c => c.includes('with_keywords=352123') && c.includes('vote_count.gte=0')))
})
test('mergeItems: a later page adds only titles not loaded yet', () => {
  assert.deepEqual(keys(mergeItems([item('movie', 1, null), item('tv', 1, null)], [item('movie', 1, null), item('movie', 2, null), item('movie', 2, null)])), ['movie:1', 'tv:1', 'movie:2'])
})
test('a failing source fails the whole list (the page says it could not load), never half a list silently', async () => {
  const { api } = stub({ '/collection/10': { parts: 'junk' } })
  await assert.rejects(api.collection([{ kind: 'collection', ids: [10] }]))
})
test('starring: the actor billed in the most finished titles (at least two), with their movies', async () => {
  const cast = (...ids: number[]) => ({ cast: ids.map(id => ({ id, name: `Actor ${id}` })) })
  const { api } = stub({ '/movie/1/credits': cast(11, 12), '/movie/2/credits': cast(12, 13), '/tv/3/credits': cast(12), '/discover/movie': { page: 1, total_pages: 1, results: [movieRaw(9, '2020-01-01')] } })
  const r = await api.starring([{ type: 'movie', id: 1 }, { type: 'movie', id: 2 }, { type: 'tv', id: 3 }])
  assert.deepEqual(r?.person, { id: 12, name: 'Actor 12' })
  assert.equal(r?.items[0].tmdb_id, 9)
  const { api: api2 } = stub({ '/movie/1/credits': cast(11), '/movie/2/credits': cast(13) })
  assert.equal(await api2.starring([{ type: 'movie', id: 1 }, { type: 'movie', id: 2 }]), null)
})

section('[Server mark and Play]')
test('Play is offered only with Jellyfin set up; Radarr alone gives the mark without Play', async () => {
  const g = globalThis as any
  const setup = (cfg: any) => { g.window = { api: { server: { config: async () => cfg }, play: { onServer: async () => ({ movie: [7], tv: [9] }) } } }; serverConfigChanged() }
  setup({ radarr: {} })
  let f = await serverFiles()
  assert.equal(f.play, false); assert.ok(f.movie.has(7))
  setup({ radarr: {}, jellyfin: {} })
  f = await serverFiles()
  assert.equal(f.play, true); assert.ok(f.tv.has(9))
  setup(null)
  f = await serverFiles()
  assert.equal(f.play, false); assert.equal(f.movie.size, 0)
  delete g.window
})

test('server:changed (a download finished) drops the remembered answer, so the next ask sees the new file', async () => {
  const g = globalThis as any
  let movies = [1], fire = () => {}
  g.window = { api: { server: { config: async () => ({ jellyfin: {} }), onChanged: (cb: () => void) => { fire = cb; return () => {} } }, play: { onServer: async () => ({ movie: movies, tv: [] }) } } }
  serverConfigChanged()
  assert.ok((await serverFiles()).movie.has(1))
  movies = [1, 2]
  assert.ok(!(await serverFiles()).movie.has(2), 'remembered for a minute')
  let told = 0
  onServerChanged(() => { told++ })
  fire()
  assert.equal(told, 1)
  assert.ok((await serverFiles()).movie.has(2))
  delete g.window
})

section('[Starring seeds]')
test('finished movies / shows only, newest finished first, at most 20; anime and unfinished left out', () => {
  const e = (type: string, id: number | null, status: string, at: string) => ({ media_type: type, tmdb_id: id, entry: { my_status: status, updated_at: at } })
  assert.deepEqual(finishedTitles([e('movie', 1, 'completed', '2026-01-01'), e('tv', 2, 'completed', '2026-03-01'), e('anime', 3, 'completed', '2026-04-01'),
    e('movie', 4, 'watching', '2026-05-01'), e('movie', null, 'completed', '2026-06-01')]), [{ type: 'tv', id: 2 }, { type: 'movie', id: 1 }])
  assert.equal(finishedTitles(Array.from({ length: 30 }, (_, i) => e('movie', i + 1, 'completed', `2026-01-${String(i + 1).padStart(2, '0')}`))).length, 20)
  assert.deepEqual(finishedTitles([]), [])
})

;(async () => {
  for (const [name, fn] of queue) {
    if (name.startsWith('\n')) { console.log(name); continue }
    try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()

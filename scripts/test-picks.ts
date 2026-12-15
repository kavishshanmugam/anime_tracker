// Tests for automatic picks: settings checks, scoring, the weekly cap and a whole run against a stubbed window.api.
// Run: npm run test:picks
import assert from 'node:assert/strict'
import { PICK_DEFAULTS, PICK_LOG, PICK_RAN, checkLog, checkPickSettings, mergeCandidates, picksLeft, rankPicks, runPicks, scorePick, seedsOf, tamilShare, type Candidate } from '../src/lib/picks'
import { tasteProfile } from '../src/lib/recommend'
import type { AnimeWithEntry, TmdbItem } from '../src/types'

let passed = 0, failed = 0
const queue: [string, () => Promise<void> | void][] = []
const test = (name: string, fn: () => Promise<void> | void) => queue.push([name, fn])
const section = (name: string) => queue.push([`\n${name}`, () => {}])

const DAY = 86_400_000
const NOW = Date.parse('2026-12-14T09:00:00Z'), TODAY = '2026-12-14'
const movie = (id: number, o: Partial<TmdbItem> = {}): TmdbItem => ({
  id: 0, tmdb_id: id, media_type: 'movie', title: `Movie ${id}`, original_language: 'en', release_date: '2026-12-01', mean_score: 75, votes: 400, genre_ids: [28], ...o,
} as TmdbItem)
const row = (o: Partial<AnimeWithEntry> & { score?: number; status?: string }): AnimeWithEntry => ({
  id: o.id ?? 1, media_type: 'movie', tmdb_id: o.tmdb_id ?? 900, title: o.title ?? 'Liked', genres: o.genres ?? '["Action"]', tags: '[]', original_language: o.original_language ?? 'en',
  entry: { my_status: o.status ?? 'completed', my_score: o.score ?? 9, rewatch_count: 0, progress: 1 },
} as unknown as AnimeWithEntry)
const S = { ...PICK_DEFAULTS, on: true }
const opts = (lib: AnimeWithEntry[] = [row({})]) => ({ taste: tasteProfile(lib), share: tamilShare(lib), settings: S, today: TODAY })

section('[Settings]')
test('off by default; hand-edited values are clamped and never switch it on', () => {
  assert.deepEqual(checkPickSettings(null), PICK_DEFAULTS)
  assert.equal(PICK_DEFAULTS.on, false)
  assert.equal(PICK_DEFAULTS.perWeek, 3)
  assert.equal(checkPickSettings({ on: 'yes' }).on, false)
  assert.deepEqual(checkPickSettings({ on: true, perWeek: 99, minRating: -4, minVotes: 2.6 }), { on: true, perWeek: 10, minRating: 0, minVotes: 3 })
})

section('[Scoring]')
test('only Tamil and English, new (≤120 days) or upcoming (≤180 days), rated and voted enough', () => {
  const o = opts()
  assert.ok(scorePick({ item: movie(1), because: [] }, o) != null)
  assert.ok(scorePick({ item: movie(1, { original_language: 'ta' }), because: [] }, o) != null)
  assert.equal(scorePick({ item: movie(1, { original_language: 'hi' }), because: [] }, o), null)
  assert.equal(scorePick({ item: movie(1, { release_date: '2026-07-01' }), because: [] }, o), null) // too old
  assert.equal(scorePick({ item: movie(1, { release_date: '2027-09-01' }), because: [] }, o), null) // too far off
  assert.equal(scorePick({ item: movie(1, { release_date: undefined }), because: [] }, o), null)
  assert.equal(scorePick({ item: movie(1, { mean_score: 60 }), because: [] }, o), null) // 6.0 < 6.5
  assert.equal(scorePick({ item: movie(1, { votes: 10 }), because: [] }, o), null)
})
test('liked titles pointing to it, matching genres and a Tamil taste raise the score', () => {
  const o = opts()
  const base = scorePick({ item: movie(1, { genre_ids: [99] }), because: [] }, o)!
  assert.ok(scorePick({ item: movie(1, { genre_ids: [28] }), because: [] }, o)! > base, 'genre match')
  assert.ok(scorePick({ item: movie(1, { genre_ids: [99] }), because: ['A', 'B'] }, o)! > base, 'recommended by liked titles')
  const tamilFan = opts([row({ original_language: 'ta' }), row({ id: 2, original_language: 'ta' })])
  assert.ok(scorePick({ item: movie(1, { original_language: 'ta' }), because: [] }, tamilFan)! > scorePick({ item: movie(1), because: [] }, tamilFan)!)
})
test('rank: best first, excluded ids and weak matches left out', () => {
  const cands: Candidate[] = [
    { item: movie(1, { genre_ids: [99] }), because: [] }, // no match at all → under PICK_MIN
    { item: movie(2), because: ['Liked'] },
    { item: movie(3), because: ['Liked', 'Other'] },
    { item: movie(4), because: ['Liked', 'Other'] },
  ]
  assert.deepEqual(rankPicks(cands, { ...opts(), exclude: new Set([4]) }).map(c => c.item.tmdb_id), [3, 2])
})
test('candidates merge per movie (TV entries dropped) and keep every liked title that pointed to them', () => {
  const m = mergeCandidates([{ items: [movie(1), { ...movie(5), media_type: 'tv' } as TmdbItem], because: 'A' }, { items: [movie(1)], because: 'B' }, { items: [movie(1)] }])
  assert.equal(m.length, 1)
  assert.deepEqual(m[0].because, ['A', 'B'])
})
test('seeds: liked movies / shows only (not anime, not planned)', () => {
  const lib = [row({ id: 1, score: 9 }), row({ id: 2, score: 4 }), row({ id: 3, status: 'plan_to_watch', score: 0 }), { ...row({ id: 4 }), media_type: 'anime' } as AnimeWithEntry]
  assert.deepEqual(seedsOf(lib).map(e => e.id), [1])
})

section('[Caps]')
test('at most perWeek in any seven days', () => {
  const at = (d: number) => new Date(NOW - d * DAY).toISOString()
  assert.equal(picksLeft([], 3, NOW), 3)
  assert.equal(picksLeft([{ tmdbId: 1, title: 'a', at: at(1) }, { tmdbId: 2, title: 'b', at: at(6.9) }], 3, NOW), 1)
  assert.equal(picksLeft([{ tmdbId: 1, title: 'a', at: at(8) }], 3, NOW), 3)
  assert.equal(picksLeft([1, 2, 3, 4].map(i => ({ tmdbId: i, title: 'x', at: at(0) })), 3, NOW), 0)
  assert.deepEqual(checkLog([{ tmdbId: 1, title: 'ok', at: at(0) }, { tmdbId: 'x' }, null, { tmdbId: 2, title: 'bad', at: 'nope' }]).map(p => p.tmdbId), [1])
})

// A whole run with window.api stubbed: what is asked of TMDB and Radarr.
function stub(o: { settings?: object | null; ran?: number; log?: object[]; rejected?: number[]; tracked?: number[]; radarr?: boolean; items?: TmdbItem[]; fail?: boolean | string }) {
  const state: Record<string, string | null> = {
    picks_settings: o.settings === null ? null : JSON.stringify(o.settings ?? { on: true }),
    [PICK_RAN]: o.ran != null ? String(o.ran) : null, [PICK_LOG]: JSON.stringify(o.log ?? []),
  }
  const calls = { tmdb: 0, requests: [] as number[] }
  ;(globalThis as any).window = {
    api: {
      db: { getAppState: async (k: string) => state[k] ?? null, setAppState: async (k: string, v: string) => { state[k] = v } },
      server: {
        config: async () => ({ radarr: o.radarr === false ? null : { root: '/movies', profile: 1 } }),
        tracked: async () => ({ requests: (o.tracked ?? []).map(ref => ({ service: 'radarr', ref })), rejected: o.rejected ?? [], notify: true }),
        request: async (id: number, opt: { via?: string }) => { assert.equal(opt.via, 'pick'); calls.requests.push(id); return o.fail === true || (o.fail && calls.requests.length === 1) ? { ok: false, reason: o.fail === true ? 'unreachable' : o.fail, message: 'down' } : { ok: true, message: 'added' } },
      },
      tmdb: {
        status: async () => ({ hasKey: true }),
        related: async () => { calls.tmdb++; return { ok: true, items: o.items ?? [] } },
        browse: async () => { calls.tmdb++; return { ok: true, items: [] } },
        tamil: async () => { calls.tmdb++; return { ok: true, items: [] } },
        ensure: async (_t: string, tmdbId: number) => ({ ok: true, id: 1000 + tmdbId }),
      },
    },
  }
  return { state, calls }
}
const lib = [row({ id: 1, tmdb_id: 900 })]
const good = [1, 2, 3, 4, 5].map(i => movie(i))

section('[Run]')
test('off (the default): nothing is asked of anyone', async () => {
  const { calls, state } = stub({ settings: null, items: good })
  assert.deepEqual(await runPicks(lib, NOW), [])
  assert.equal(calls.tmdb, 0); assert.equal(state[PICK_RAN], null)
})
test('on: picks the best up to the weekly cap, logs them, and says the day it ran', async () => {
  const { calls, state } = stub({ items: good })
  assert.equal((await runPicks(lib, NOW)).length, 3)
  assert.equal(calls.requests.length, 3)
  assert.equal(checkLog(JSON.parse(state[PICK_LOG]!)).length, 3)
  assert.equal(state[PICK_RAN], String(NOW))
})
test('once a day: a second run the same day asks nothing', async () => {
  const { calls } = stub({ items: good, ran: NOW - 3_600_000 })
  assert.deepEqual(await runPicks(lib, NOW), [])
  assert.equal(calls.tmdb, 0)
})
test('cap already used this week: nothing requested', async () => {
  const { calls } = stub({ items: good, log: [1, 2, 3].map(i => ({ tmdbId: 50 + i, title: 'x', at: new Date(NOW - DAY).toISOString() })) })
  assert.deepEqual(await runPicks(lib, NOW), [])
  assert.equal(calls.requests.length, 0)
})
test('never re-requests: Not interested, already asked for, picked before, already in the library', async () => {
  const { calls } = stub({ items: good, rejected: [1], tracked: [2], log: [{ tmdbId: 3, title: 'x', at: new Date(NOW - 30 * DAY).toISOString() }], settings: { on: true, perWeek: 10 } })
  await runPicks([...lib, row({ id: 7, tmdb_id: 4 })], NOW)
  assert.deepEqual(calls.requests, [1005])
})
test('no Radarr folder / quality: nothing is asked of TMDB', async () => {
  const { calls } = stub({ items: good, radarr: false })
  assert.deepEqual(await runPicks(lib, NOW), [])
  assert.equal(calls.tmdb, 0)
})
test('Radarr not answering: stops after the first failure, logs nothing', async () => {
  const { calls, state } = stub({ items: good, fail: true })
  assert.deepEqual(await runPicks(lib, NOW), [])
  assert.equal(calls.requests.length, 1)
  assert.deepEqual(JSON.parse(state[PICK_LOG]!), [])
})
test('one title Radarr does not find or take: skipped, the next ones are still asked for', async () => {
  for (const fail of ['not-found', 'rejected']) {
    const { calls } = stub({ items: good, fail })
    assert.equal((await runPicks(lib, NOW)).length, 3)
    assert.equal(calls.requests.length, 4)
  }
})

;(async () => {
  for (const [name, fn] of queue) {
    if (name.startsWith('\n')) { console.log(name); continue }
    try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
  }
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()

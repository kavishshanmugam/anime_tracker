// Tests for Seen (src/lib/seen.ts): the one filter of the suggestion rows, what Seen writes, Undo putting back exactly
// what was there, Rewatch, the Watched list, and what the home server is told (stubbed window.api: nothing is contacted).
// Run: npm run test:seen
import assert from 'node:assert/strict'
import { addToMyList, rowMatcher, statusChanged } from '../src/lib/mylist'
import { isSeen, markSeenById, rememberBefore, rewatchPatch, seenPatch, takeBefore, undoPatch, undoSeenById, unseenOnly, watchedList } from '../src/lib/seen'
import type { LibraryEntry } from '../src/types'

let passed = 0, failed = 0
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
}
const TODAY = '2026-12-15'

// ---- a stubbed window.api: app_state in memory, the server's list:add / list:remove recorded
const state = new Map<string, string>(), asked: string[] = [], events: string[] = []
;(globalThis as any).window = {
  api: {
    db: {
      getAppState: async (k: string) => state.get(k) ?? null, setAppState: async (k: string, v: string) => { state.set(k, v) },
      // The library table (only the fields written): upsert = partial update or insert with defaults.
      getLibraryEntry: async (id: number) => db.get(id) ?? null,
      upsertLibraryEntry: async ({ anime_id, ...p }: any) => { db.set(anime_id, { my_status: 'plan_to_watch', progress: 0, finished_at: null, rewatch_count: 0, my_score: null, ...db.get(anime_id), ...p }) },
      deleteLibraryEntry: async (id: number) => { db.delete(id) },
    },
    server: {
      listAdd: async (id: number) => { asked.push(`add ${id}`); return { ok: true, server: true, message: `asked for ${id}` } },
      listRemove: async (id: number) => { asked.push(`remove ${id}`); return { ok: true, onServer: true, message: 'stopped' } },
      config: async () => null,
    },
  },
  dispatchEvent: (e: any) => { events.push(e.type); e.detail?.done?.(); return true },
}
;(globalThis as any).CustomEvent ??= class { constructor(public type: string, o: any) { (this as any).detail = o?.detail } }
;(globalThis as any).Event ??= class { constructor(public type: string) {} }

// ---- the library as useLibrary keeps it: a write, then My List and the server follow the status change (statusChanged)
type E = Pick<LibraryEntry, 'my_status' | 'progress' | 'finished_at' | 'rewatch_count' | 'my_score'> & Partial<LibraryEntry>
const db = new Map<number, E>(), toasts: string[] = []
const update = async (id: number, p: Partial<LibraryEntry>) => {
  const before = db.get(id)?.my_status
  db.set(id, { my_status: 'plan_to_watch', progress: 0, finished_at: null, rewatch_count: 0, my_score: null, ...db.get(id), ...p } as E)
  if (p.my_status) await statusChanged(id, before, p.my_status, t => toasts.push(t))
}
// What the cards and the title page call (useMyList / AnimeDetail add only a refresh and the toast).
const markSeen = (id: number, anime: { episodes_total: number | null; media_type: string }) => markSeenById(id, anime, db.get(id) ?? null, TODAY, t => toasts.push(t))
const undoSeen = (id: number) => undoSeenById(id, t => toasts.push(t))
const rewatch = async (id: number) => { await takeBefore(id); await update(id, rewatchPatch(db.get(id), TODAY)) }
const reset = () => { db.clear(); state.clear(); asked.length = 0; events.length = 0; toasts.length = 0 }

;(async () => {
  console.log('\n[The shared filter]')
  const library = [
    { id: 1, anilist_id: null, mal_id: null, media_type: 'movie', tmdb_id: 550, entry: { my_status: 'completed' } },
    { id: 2, anilist_id: 21, mal_id: 21, media_type: 'anime', tmdb_id: null, entry: { my_status: 'watching' } },
    { id: 3, anilist_id: null, mal_id: 5114, media_type: 'anime', tmdb_id: null, entry: { my_status: 'completed' } },
    { id: 4, anilist_id: null, mal_id: null, media_type: 'tv', tmdb_id: 1399, entry: { my_status: 'completed' } },
  ] as any[]
  const rowOf = rowMatcher(library), seen = (m: any) => isSeen(rowOf(m)?.entry)
  await test('a seen title leaves the row, matched by TMDB type + id, AniList id, MAL id or row id; the rest stays in order', () => {
    const items = [{ media_type: 'movie', tmdb_id: 550 }, { media_type: 'tv', tmdb_id: 550 }, { media_type: 'tv', tmdb_id: 1399 }, { media_type: 'movie', tmdb_id: 13 }]
    assert.deepEqual(unseenOnly(items, seen, m => ({ type: m.media_type, tmdbId: m.tmdb_id })).map(m => `${m.media_type}${m.tmdb_id}`), ['tv550', 'movie13'])
    const anime = [{ id: 21, idMal: 21 }, { id: 99, idMal: 5114 }, { id: 7, idMal: null }]
    assert.deepEqual(unseenOnly(anime, seen, m => ({ anilistId: m.id, malId: m.idMal })).map(m => m.id), [21, 7])
    assert.equal(seen({ id: 4 }), true)
    assert.equal(seen({ id: 2 }), false)
  })
  await test('a Top 10 keeps ten: the next ones of the same list fill in for the seen ones', () => {
    const list = Array.from({ length: 20 }, (_, i) => ({ media_type: 'movie', tmdb_id: i === 2 ? 550 : 1000 + i }))
    const top = unseenOnly(list, seen, m => ({ type: m.media_type, tmdbId: m.tmdb_id })).slice(0, 10)
    assert.equal(top.length, 10)
    assert.ok(!top.some(m => m.tmdb_id === 550))
    assert.equal(top[9].tmdb_id, 1010)
  })

  console.log('\n[What Seen writes]')
  await test('Completed, every episode, finished today; a movie without a count = 1; a running show keeps a later progress', () => {
    assert.deepEqual(seenPatch({ episodes_total: 12, media_type: 'anime' }, { progress: 3 }, TODAY), { my_status: 'completed', progress: 12, finished_at: TODAY })
    assert.deepEqual(seenPatch({ episodes_total: null, media_type: 'movie' }, null, TODAY), { my_status: 'completed', progress: 1, finished_at: TODAY })
    assert.deepEqual(seenPatch({ episodes_total: null, media_type: 'tv' }, { progress: 8 }, TODAY), { my_status: 'completed', progress: 8, finished_at: TODAY })
    assert.ok(!('my_score' in seenPatch({ episodes_total: 1, media_type: 'movie' }, null, TODAY)), 'the rating is never touched')
  })

  console.log('\n[Seen and Undo]')
  await test('on My List: Seen moves it off and stops its downloads quietly (no keep-or-delete question); Undo puts it back exactly and asks the server again', async () => {
    reset()
    db.set(10, { my_status: 'watching', progress: 4, finished_at: null, rewatch_count: 0, my_score: 8 })
    await markSeen(10, { episodes_total: 10, media_type: 'tv' })
    assert.deepEqual(db.get(10), { my_status: 'completed', progress: 10, finished_at: TODAY, rewatch_count: 0, my_score: 8 })
    db.set(10, { ...db.get(10)!, started_at: TODAY, last_watched_at: 'x' }) // as if the status rule had filled dates in
    assert.deepEqual(asked, ['remove 10'])
    assert.ok(!events.includes('mylist:remove'), 'no question')
    await undoSeen(10)
    assert.deepEqual(db.get(10), { my_status: 'watching', progress: 4, finished_at: null, rewatch_count: 0, my_score: 8, started_at: null, last_watched_at: null })
    assert.deepEqual(asked, ['remove 10', 'add 10'])
    assert.equal(state.get('seen_before'), '{}', 'the saved state is used up')
  })
  await test('not in the library before: Seen adds it as Completed; Undo removes it again (nothing asked of the server)', async () => {
    reset()
    await markSeen(11, { episodes_total: 1, media_type: 'movie' })
    assert.equal(db.get(11)?.my_status, 'completed')
    await undoSeen(11)
    assert.equal(db.has(11), false)
    assert.deepEqual(asked, [])
  })
  await test('On hold / Dropped before: put back as it was, no server traffic either way', async () => {
    reset()
    db.set(12, { my_status: 'on_hold', progress: 2, finished_at: null, rewatch_count: 1, my_score: null })
    await markSeen(12, { episodes_total: 24, media_type: 'anime' })
    await undoSeen(12)
    assert.deepEqual(db.get(12), { my_status: 'on_hold', progress: 2, finished_at: null, rewatch_count: 1, my_score: null, started_at: null, last_watched_at: null })
    assert.deepEqual(asked, [])
  })
  await test('start and last-watched dates come back too; an Undo acts on its own title only (another title seen meanwhile is untouched)', async () => {
    reset()
    db.set(30, { my_status: 'plan_to_watch', progress: 0, finished_at: null, rewatch_count: 0, my_score: null, started_at: '2026-01-01', last_watched_at: '2026-01-02T10:00:00Z' })
    db.set(31, { my_status: 'watching', progress: 2, finished_at: null, rewatch_count: 0, my_score: 7 })
    await markSeen(30, { episodes_total: 1, media_type: 'movie' })
    await markSeen(31, { episodes_total: 8, media_type: 'tv' }) // the page moved on to another title and marked it too
    await undoSeen(30) // the first toast's Undo, clicked late
    assert.deepEqual(db.get(30), { my_status: 'plan_to_watch', progress: 0, finished_at: null, rewatch_count: 0, my_score: null, started_at: '2026-01-01', last_watched_at: '2026-01-02T10:00:00Z' })
    assert.equal(db.get(31)?.my_status, 'completed')
    assert.deepEqual(asked, ['remove 30', 'remove 31', 'add 30'])
  })
  await test('two titles marked at once: both states are saved, both Undos put them back', async () => {
    reset()
    db.set(40, { my_status: 'watching', progress: 3, finished_at: null, rewatch_count: 0, my_score: null })
    db.set(41, { my_status: 'on_hold', progress: 5, finished_at: null, rewatch_count: 0, my_score: null })
    await Promise.all([markSeen(40, { episodes_total: 10, media_type: 'tv' }), markSeen(41, { episodes_total: 12, media_type: 'anime' })])
    assert.deepEqual(Object.keys(JSON.parse(state.get('seen_before')!)).sort(), ['40', '41'])
    await Promise.all([undoSeen(40), undoSeen(41)])
    assert.deepEqual([db.get(40)?.my_status, db.get(40)?.progress, db.get(41)?.my_status, db.get(41)?.progress], ['watching', 3, 'on_hold', 5])
    assert.equal(state.get('seen_before'), '{}')
  })
  await test('Undo seen with nothing saved (completed before 0.11): Plan to Watch from the start, and no download is asked for', async () => {
    reset()
    db.set(50, { my_status: 'completed', progress: 1, finished_at: '2025-05-05', rewatch_count: 0, my_score: 6 })
    await undoSeen(50)
    assert.deepEqual([db.get(50)?.my_status, db.get(50)?.progress, db.get(50)?.finished_at, db.get(50)?.my_score], ['plan_to_watch', 0, null, 6])
    assert.deepEqual(asked, [])
  })
  await test('Undo seen of a title completed some other way (nothing saved): back to unwatched, on My List', async () => {
    assert.deepEqual(undoPatch(undefined), { my_status: 'plan_to_watch', progress: 0, finished_at: null })
    assert.equal(undoPatch(null), 'remove')
    const b = { my_status: 'completed' as const, progress: 3, finished_at: '2020-01-01', started_at: '2019-12-01', last_watched_at: null }
    assert.deepEqual(undoPatch(b), b)
  })

  console.log('\n[Rewatch]')
  await test('Watching from the start, one more rewatch, finish date cleared; entering My List asks the server for it again (list:add)', async () => {
    reset()
    db.set(20, { my_status: 'completed', progress: 1, finished_at: '2026-01-02', rewatch_count: 1, my_score: 9 })
    await rememberBefore(20, { my_status: 'plan_to_watch', progress: 0, finished_at: null })
    await rewatch(20)
    assert.deepEqual(db.get(20), { my_status: 'watching', progress: 0, finished_at: null, rewatch_count: 2, my_score: 9, started_at: TODAY } as any)
    assert.deepEqual(asked, ['add 20'])
    assert.deepEqual(toasts, ['asked for 20'])
    assert.equal(state.get('seen_before'), '{}', 'a later Undo seen does not bring back the old state')
  })
  await test('+ My List on a seen title: a rewatch from the start (progress 0), so the server gets the first episodes', async () => {
    reset()
    db.set(21, { my_status: 'completed', progress: 12, finished_at: '2026-01-02', rewatch_count: 0, my_score: null })
    await rememberBefore(21, { my_status: 'watching', progress: 11 })
    await addToMyList(21, db.get(21))
    assert.deepEqual([db.get(21)!.my_status, db.get(21)!.progress, db.get(21)!.rewatch_count, db.get(21)!.finished_at], ['watching', 0, 1, null])
    assert.deepEqual([asked, state.get('seen_before')], [['add 21'], '{}'])
  })
  // What list:add then does on the server (Radarr: monitored again + MoviesSearch when the file is gone; Sonarr: the
  // next 2 episodes from where you are, i.e. the first 2 after a rewatch) is covered by test-mylist's "added again" cases.

  console.log('\n[My List → Watched]')
  await test('only seen titles, newest finished first, filtered by kind (TMDB rows by media_type, the rest anime)', () => {
    const rows = [
      { id: 1, media_type: 'movie', format: null, entry: { my_status: 'completed', finished_at: '2026-03-01', updated_at: '' } },
      { id: 2, media_type: 'tv', format: null, entry: { my_status: 'completed', finished_at: '2026-12-01', updated_at: '' } },
      { id: 3, media_type: null, format: 'TV', entry: { my_status: 'completed', finished_at: null, updated_at: '2026-06-01 10:00:00' } },
      { id: 4, media_type: 'movie', format: null, entry: { my_status: 'watching', finished_at: null, updated_at: '' } },
    ] as any[]
    assert.deepEqual(watchedList(rows).map(r => r.id), [2, 3, 1])
    assert.deepEqual(watchedList(rows, 'movie').map(r => r.id), [1])
    assert.deepEqual(watchedList(rows, 'anime').map(r => r.id), [3])
  })

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()

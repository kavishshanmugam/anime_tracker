// Tests for movies + TV shows next to anime: the migration, the shared tables, the guards around anime-only
// machinery, and the TMDB client (stubbed fetch only: nothing here touches the network). Run: npm run test:media
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { autoStatus } from '../electron/auto-status'
import { getAllEntryAnimeIds, getSyncEntries, initDatabase, registerAllHandlers } from '../electron/database'
import { mergePlan, type RemoteEntry } from '../electron/sync-merge'
import { isAnime, mediaTypeOf, parseMediaFilter, seasonEpisode } from '../src/lib/media'
import { animeLookupOrder, parseAnimeParam, tmdbPath } from '../src/lib/watch'

let passed = 0, failed = 0
const pending: Promise<void>[] = []
function test(name: string, fn: () => void | Promise<void>) {
  const ok = () => { passed++; console.log(`  ✓ ${name}`) }
  const bad = (e: any) => { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
  try { const r = fn(); if (r instanceof Promise) pending.push(r.then(ok, bad)); else ok() } catch (e) { bad(e) }
}

// The `anime` and `library_entry` tables exactly as they were before media types existed.
const OLD_SCHEMA = `
CREATE TABLE anime (
  id INTEGER PRIMARY KEY AUTOINCREMENT, mal_id INTEGER UNIQUE, anilist_id INTEGER UNIQUE, title TEXT NOT NULL, title_en TEXT, title_jp TEXT,
  cover_url TEXT, banner_url TEXT, cover_accent TEXT, episodes_total INTEGER, airing_status TEXT, season TEXT, season_year INTEGER,
  studio TEXT, genres TEXT, tags TEXT, synopsis TEXT, mean_score INTEGER, format TEXT, source TEXT, duration INTEGER,
  relations TEXT, external_links TEXT, updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE library_entry (
  id INTEGER PRIMARY KEY AUTOINCREMENT, anime_id INTEGER NOT NULL UNIQUE REFERENCES anime(id), my_status TEXT NOT NULL DEFAULT 'plan_to_watch',
  my_score INTEGER, progress INTEGER NOT NULL DEFAULT 0, rewatch_count INTEGER NOT NULL DEFAULT 0, started_at TEXT, finished_at TEXT,
  last_watched_at TEXT, notes TEXT, custom_tags TEXT, source TEXT NOT NULL DEFAULT 'manual', updated_at TEXT DEFAULT (datetime('now'))
);
INSERT INTO anime (id, mal_id, anilist_id, title, episodes_total, airing_status, duration, genres) VALUES
  (1, 20, 21, 'One Piece', NULL, 'RELEASING', 24, '["Action"]'),
  (2, 5114, 5114, 'Fullmetal Alchemist: Brotherhood', 64, 'FINISHED', NULL, '["Action","Drama"]');
INSERT INTO library_entry (anime_id, my_status, my_score, progress, notes, custom_tags) VALUES
  (1, 'watching', 9, 3, 'so long', '["shounen"]'),
  (2, 'completed', 10, 64, NULL, NULL);
`

async function main() {
  const wasm = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-media-test-'))
  const file = path.join(dir, 'senpai.db')
  const SQL = await initSqlJs({ locateFile: () => wasm })
  const old = new SQL.Database()
  old.run(OLD_SCHEMA)
  fs.writeFileSync(file, Buffer.from(old.export()))

  await initDatabase(wasm, file)
  const handlers: Record<string, (...a: any[]) => any> = {}
  registerAllHandlers({ handle: (name: string, fn: any) => { handlers[name] = fn } } as any)
  const call = (name: string, ...args: any[]) => handlers[name](null, ...args)
  const anime = (id: number) => call('db:getAnime', id), entry = (id: number) => call('db:getLibraryEntry', id)

  console.log('\n[Migration of a database from before media types]')
  test('existing anime rows are intact and become media_type "anime" with no TMDB id', () => {
    const rows = call('db:getAllAnime')
    assert.equal(rows.length, 2)
    const fma = anime(2)
    assert.deepEqual([fma.title, fma.mal_id, fma.anilist_id, fma.episodes_total, fma.airing_status, fma.genres], ['Fullmetal Alchemist: Brotherhood', 5114, 5114, 64, 'FINISHED', '["Action","Drama"]'])
    for (const r of rows) { assert.equal(r.media_type, 'anime'); assert.equal(r.tmdb_id, null) }
  })
  test('library entries are intact', () => {
    assert.deepEqual([entry(1).my_status, entry(1).my_score, entry(1).progress, entry(1).notes, entry(1).custom_tags], ['watching', 9, 3, 'so long', '["shounen"]'])
    assert.deepEqual([entry(2).my_status, entry(2).progress], ['completed', 64])
    assert.equal(call('db:getLibrary').length, 2)
  })
  test('opening the migrated file again changes nothing (the migration is additive and runs once)', async () => {
    await initDatabase(wasm, file)
    assert.equal(call('db:getAllAnime').length, 2)
    assert.equal(anime(1).media_type, 'anime')
  })
  await Promise.all(pending)

  console.log('\n[One table, three types]')
  const movie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix', episodes_total: 1, airing_status: 'FINISHED', duration: 136 })
  const tv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 603, title: 'Some Show', episodes_total: 10, airing_status: 'FINISHED', duration: 50 })
  test('a TMDB id is unique per type: the same movie again is the same row, the same number as a TV show is another', () => {
    assert.notEqual(movie, tv)
    assert.equal(call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix (1999)' }), movie)
    assert.equal(anime(movie).title, 'The Matrix (1999)')
    assert.equal(call('db:getAllAnime').filter((r: any) => r.tmdb_id === 603).length, 2)
  })
  test('the database itself refuses a second row with the same (type, TMDB id)', () => {
    // INSERT OR REPLACE (import) keeps one row per (type, id): the unique index is what makes it replace.
    call('db:importData', JSON.stringify({ anime: [{ id: 9001, media_type: 'movie', tmdb_id: 777, title: 'A' }, { id: 9002, media_type: 'movie', tmdb_id: 777, title: 'B' }] }))
    assert.deepEqual(call('db:getAllAnime').filter((r: any) => r.tmdb_id === 777).map((r: any) => r.title), ['B'])
  })
  test('an AniList / MAL id equal to a TMDB id is a different show', () => {
    const a = call('db:upsertAnime', { anilist_id: 603, mal_id: 603, title: 'Anime 603' })
    assert.ok(a !== movie && a !== tv)
    assert.equal(anime(a).media_type, 'anime')
    assert.equal(call('db:getAnimeByAnilistId', 603).id, a)
  })
  test('a movie / TV row never gets AniList / MAL ids; an anime row never gets a TMDB id', () => {
    call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix', anilist_id: 21, mal_id: 20 })
    assert.deepEqual([anime(movie).anilist_id, anime(movie).mal_id], [null, null])
    assert.equal(anime(1).title, 'One Piece') // the anime that owns those ids was not touched
    call('db:upsertAnime', { anilist_id: 21, tmdb_id: 5, title: 'One Piece' })
    assert.equal(anime(1).tmdb_id, null)
  })
  test('a row keeps its type; bad input is refused', () => {
    assert.throws(() => call('db:upsertAnime', { media_type: 'book', tmdb_id: 1, title: 'x' }))
    assert.throws(() => call('db:upsertAnime', { media_type: 'movie', title: 'no id' }))
    assert.throws(() => call('db:upsertAnime', { media_type: 'tv', tmdb_id: -4, title: 'bad id' }))
    assert.throws(() => call('db:upsertAnime', { media_type: 'tv', tmdb_id: 1.5, title: 'bad id' }))
    assert.equal(anime(tv).media_type, 'tv')
  })
  test('mediaTypeOf / isAnime: only "tv" and "movie" are not anime', () => {
    assert.equal(isAnime(anime(1)), true); assert.equal(isAnime(anime(movie)), false); assert.equal(isAnime(anime(tv)), false)
    for (const v of [undefined, null, {}, { media_type: null }, { media_type: 'anime' }, { media_type: 'MOVIE' }, { media_type: 'x' }]) assert.equal(mediaTypeOf(v as any), 'anime')
    assert.equal(parseMediaFilter('tv'), 'tv'); assert.equal(parseMediaFilter('all'), ''); assert.equal(parseMediaFilter(null), '')
    assert.equal(seasonEpisode(2, 5), 'S02E05'); assert.equal(seasonEpisode(12, 101), 'S12E101')
  })

  console.log('\n[Status follows progress for movies and TV]')
  test('a movie: watched → Completed, with start and finish dates', () => {
    call('db:upsertLibraryEntry', { anime_id: movie, my_status: 'plan_to_watch', progress: 0 })
    call('db:upsertLibraryEntry', { anime_id: movie, progress: 1 })
    const e = entry(movie)
    assert.equal(e.my_status, 'completed'); assert.equal(e.progress, 1)
    assert.match(e.finished_at, /^\d{4}-\d\d-\d\d$/); assert.match(e.started_at, /^\d{4}-\d\d-\d\d$/)
  })
  test('a finished TV show: first episode → Watching, last episode → Completed', () => {
    call('db:upsertLibraryEntry', { anime_id: tv, progress: 1 })
    assert.equal(entry(tv).my_status, 'watching')
    call('db:upsertLibraryEntry', { anime_id: tv, progress: 10 })
    assert.equal(entry(tv).my_status, 'completed')
  })
  test('a TV show that is still running is not completed by reaching the last listed episode; an unreleased movie neither', () => {
    const base = { current: { my_status: 'watching', progress: 9, started_at: '2026-01-01', finished_at: null }, today: '2026-12-07' }
    assert.deepEqual(autoStatus({ ...base, data: { progress: 10 }, episodesTotal: 10, airingStatus: 'RELEASING' }), {})
    assert.deepEqual(autoStatus({ ...base, data: { progress: 10 }, episodesTotal: 10, airingStatus: 'CANCELLED' }), { my_status: 'completed', finished_at: '2026-12-07' })
    assert.deepEqual(autoStatus({ data: { progress: 1 }, current: null, episodesTotal: 1, airingStatus: 'NOT_YET_RELEASED', today: '2026-12-07' }), { my_status: 'watching', started_at: '2026-12-07' })
  })

  console.log('\n[AniList / MAL sync never sees movies or TV]')
  test('the rows sync compares and the rows "sync whole library" sends are anime only', () => {
    const ids = getSyncEntries().map(r => r.anime_id)
    assert.ok(ids.includes(1) && ids.includes(2))
    assert.ok(!ids.includes(movie) && !ids.includes(tv))
    assert.deepEqual([...getAllEntryAnimeIds()].sort(), [1, 2])
  })
  test('a site entry whose id equals a TMDB id is never matched to the movie / TV row', () => {
    for (const service of ['anilist', 'mal'] as const) {
      const remote: RemoteEntry = { anilistId: 603, malId: 603, title: 'Site 603', status: 'dropped', progress: 0, score: 1, started_at: null, finished_at: null, rewatch: 0, updatedAt: Date.now() + 86_400_000 }
      const plan = mergePlan(service, getSyncEntries(), [remote])
      const touched = [...plan.toApplyLocally, ...plan.toPush, ...plan.toLink].map(x => x.anime_id)
      assert.ok(!touched.includes(movie) && !touched.includes(tv), service)
      assert.equal(plan.newLocal.length, 1) // proposed as a new anime instead
    }
  })

  console.log('\n[Route parameter]')
  test('tm-movie-<id> / tm-tv-<id> are TMDB ids; the other forms are unchanged', () => {
    assert.deepEqual(parseAnimeParam('tm-movie-603'), { tmdb: { type: 'movie', id: 603 } })
    assert.deepEqual(parseAnimeParam('tm-tv-1399'), { tmdb: { type: 'tv', id: 1399 } })
    assert.deepEqual(parseAnimeParam(tmdbPath('tv', 1399).split('/').pop()), { tmdb: { type: 'tv', id: 1399 } })
    assert.deepEqual(parseAnimeParam('21'), { localId: 21 })
    assert.deepEqual(parseAnimeParam('al-21'), { anilistId: 21 })
    assert.deepEqual(animeLookupOrder('tm-movie-603'), [{ by: 'tmdb', id: 603, type: 'movie' }])
    assert.deepEqual(animeLookupOrder('21'), [{ by: 'local', id: 21 }, { by: 'anilist', id: 21 }, { by: 'remote', id: 21 }])
  })
  test('anything else is invalid', () => {
    for (const bad of ['tm-603', 'tm-movie-', 'tm-movie-0', 'tm-movie-01', 'tm-book-5', 'tm-tv-5x', 'tm-tv--5', 'TM-TV-5', 'tm-movie-12345678901', 'tm-movie-603/../1', ' tm-tv-5', 'al-tm-tv-5'])
      assert.equal(parseAnimeParam(bad), null, bad)
    assert.deepEqual(animeLookupOrder('tm-book-5'), [])
  })

  console.log('\n[Stats with mixed types]')
  test('totals count every type; hours use each row\'s own runtime', () => {
    // anime: 3 × 24 + 64 × 24 (no runtime → anime default) · movie: 1 × 136 · tv: 10 × 50
    const s = call('db:getStats')
    assert.equal(s.totalAnime, 4)
    assert.equal(s.totalEpisodes, 3 + 64 + 1 + 10)
    assert.equal(s.totalHours, Math.round((3 * 24 + 64 * 24 + 136 + 10 * 50) / 60))
    assert.deepEqual(s.byType, { anime: 2, movie: 1, tv: 1 })
    assert.equal(s.byStatus.completed, 3)
  })
  test('a movie / TV row without a runtime gets a movie- / TV-sized default, not the anime one', () => {
    const before = call('db:getStats').totalHours
    const m = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 11, title: 'No runtime', episodes_total: 1 })
    const t = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 11, title: 'No runtime', episodes_total: 20 })
    call('db:upsertLibraryEntry', { anime_id: m, progress: 1 })
    call('db:upsertLibraryEntry', { anime_id: t, progress: 20 })
    const mins = (3 * 24 + 64 * 24 + 136 + 10 * 50) + 110 + 20 * 45
    assert.equal(call('db:getStats').totalHours, Math.round(mins / 60))
    assert.ok(call('db:getStats').totalHours > before)
    call('db:deleteLibraryEntry', m); call('db:deleteLibraryEntry', t)
  })
  test('year in review rows carry the type and a usable runtime', () => {
    call('db:addWatchEvent', { anime_id: movie, episode: 1 })
    const w = call('db:getWrapped', new Date().getFullYear())
    const row = w.shows.find((r: any) => r.id === movie)
    assert.deepEqual([row.media_type, row.duration], ['movie', 136])
  })

  console.log('\n[Backup]')
  test('export → import keeps media_type and tmdb_id', () => {
    const json = call('db:exportData')
    const dump = JSON.parse(json)
    assert.deepEqual(dump.anime.find((r: any) => r.id === movie).media_type, 'movie')
    assert.deepEqual(dump.anime.find((r: any) => r.id === tv).tmdb_id, 603)
    call('db:importData', json)
    assert.deepEqual([anime(movie).media_type, anime(movie).tmdb_id, anime(tv).media_type], ['movie', 603, 'tv'])
    assert.equal(entry(movie).my_status, 'completed')
  })
  test('a backup from before media types imports as anime; an unknown type becomes anime', () => {
    call('db:importData', JSON.stringify({ anime: [{ id: 9100, anilist_id: 9100, title: 'Old backup row' }, { id: 9101, title: 'Odd', media_type: 'hologram' }] }))
    assert.equal(anime(9100).media_type, 'anime')
    assert.equal(anime(9101).media_type, 'anime')
  })

  await Promise.all(pending)
  fs.rmSync(dir, { recursive: true, force: true })
}

main().catch(e => { failed++; console.log(`  ✕ tests crashed\n      ${e?.stack ?? e}`) }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

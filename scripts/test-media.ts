// Tests for movies + TV shows next to anime: the migration, the shared tables, the guards around anime-only
// machinery, and the TMDB client (stubbed fetch only: nothing here touches the network). Run: npm run test:media
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import initSqlJs from 'sql.js'
import { secondaryTitle } from '../src/lib/title'
import { autoStatus } from '../electron/auto-status'
import { getAllEntryAnimeIds, getAppState, getSyncEntries, initDatabase, registerAllHandlers, setAppState } from '../electron/database'
import { mergePlan, type RemoteEntry } from '../electron/sync-merge'
import { completionTotal, isAnime, mediaTypeOf, parseMediaFilter, seasonEpisode } from '../src/lib/media'
import { animeLookupOrder, parseAnimeParam, tmdbPath, watchPath } from '../src/lib/watch'
import { computeUpNext, latestAired } from '../src/lib/upnext'
import { progressAfterWatching } from '../src/lib/progress'
import {
  OUT_AFTER_DAYS, outDay, TmdbError, absoluteOf, airedCount, airingAt, createTmdb, day, ensureTitle, flattenSeasons, image, indiaRelease, loadSeasons, mapListItem, mapMovie, mapSeason, mapTv,
  saveTitle, scheduleRows, seasonCounts, seasonEpisodeOf, syncLibrary,
} from '../electron/tmdb'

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
  const movie = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix', episodes_total: 1, airing_status: 'FINISHED', duration: 136, original_language: 'en' })
  const tv = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 603, title: 'Some Show', episodes_total: 10, airing_status: 'FINISHED', duration: 50, original_language: 'en' })
  test('a TMDB id is unique per type: the same movie again is the same row, the same number as a TV show is another', () => {
    assert.notEqual(movie, tv)
    assert.equal(call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix (1999)' }), movie)
    assert.equal(anime(movie).title, 'The Matrix (1999)')
    assert.equal(call('db:getAllAnime').filter((r: any) => r.tmdb_id === 603).length, 2)
  })
  test('import keeps one row per (type, TMDB id): a title that is already here is updated under its own id (file ids are never kept)', () => {
    call('db:importData', JSON.stringify({ anime: [{ id: 9001, media_type: 'movie', tmdb_id: 777, title: 'A' }, { id: 9002, media_type: 'movie', tmdb_id: 777, title: 'B' }] }))
    const rows = call('db:getAllAnime').filter((r: any) => r.tmdb_id === 777)
    assert.deepEqual([rows.length, rows[0].title, rows[0].id !== 9001 && rows[0].id !== 9002], [1, 'B', true])
  })
  test('import: a title saved here under another id keeps its row, entry, events and schedule; the imported ones follow it', () => {
    const local = call('db:upsertAnime', { media_type: 'tv', tmdb_id: 4242, title: 'Local copy', episodes_total: 8 })
    call('db:upsertLibraryEntry', { anime_id: local, my_status: 'watching', progress: 2, notes: 'mine' })
    call('db:addWatchEvent', { anime_id: local, episode: 2 })
    call('db:upsertAiringSchedule', { anime_id: local, episode: 3, airing_at: '2026-12-20T01:00:00.000Z' })
    const other = call('db:getAllAnime').length
    call('db:importData', JSON.stringify({
      anime: [{ id: 31337, media_type: 'tv', tmdb_id: 4242, title: 'From the backup', episodes_total: 8 }],
      library_entry: [{ anime_id: 31337, my_status: 'watching', progress: 5 }],
      watch_event: [{ anime_id: 31337, episode: 5, watched_at: '2026-12-01T00:00:00.000Z', source: 'manual' }],
      airing_schedule: [{ anime_id: 31337, episode: 6, airing_at: '2026-12-27T01:00:00.000Z' }],
    }))
    assert.equal(call('db:getAllAnime').length, other) // no second row, none lost
    assert.equal(anime(31337), null)
    assert.equal(anime(local).title, 'From the backup')
    assert.equal(entry(local).progress, 5)
    assert.deepEqual(call('db:getWatchEvents', local).map((e: any) => e.episode).sort(), [2, 5])
    assert.deepEqual(call('db:getAiringSchedule', '1900-01-01', '2200-01-01').filter((r: any) => r.anime_id === local).map((r: any) => r.episode), [3, 6])
    assert.equal(call('db:getAiringSchedule', '1900-01-01', '2200-01-01').some((r: any) => r.anime_id === 31337), false)
    call('db:deleteLibraryEntry', local)
  })
  test('import: another title in the backup that has the id a kept local movie / TV row lives under gets a new id (either order in the file)', () => {
    for (const [n, first] of [[5150, 'twin'], [5160, 'other']] as const) {
      const local = call('db:upsertAnime', { media_type: 'movie', tmdb_id: n, title: 'Local movie' })
      call('db:upsertLibraryEntry', { anime_id: local, my_status: 'completed', progress: 1, notes: 'mine' })
      const twin = { id: 70000 + n, media_type: 'movie', tmdb_id: n, title: 'Movie from the backup' }
      const other = { id: local, anilist_id: 880000 + n, title: 'A different anime with the same id' }
      call('db:importData', JSON.stringify({
        anime: first === 'twin' ? [twin, other] : [other, twin],
        library_entry: [{ anime_id: twin.id, my_status: 'completed', progress: 1 }, { anime_id: local, my_status: 'watching', progress: 3 }],
        watch_event: [{ anime_id: local, episode: 3, watched_at: '2026-12-01T00:00:00.000Z', source: 'manual' }],
      }))
      assert.deepEqual([anime(local).media_type, anime(local).tmdb_id, anime(local).title], ['movie', n, 'Movie from the backup'], first)
      assert.deepEqual([entry(local).my_status, entry(local).progress], ['completed', 1], first)
      const moved = call('db:getAnimeByAnilistId', 880000 + n)
      assert.ok(moved && moved.id !== local && moved.id !== twin.id, first)
      assert.deepEqual([entry(moved.id).my_status, entry(moved.id).progress], ['watching', 3], first) // its entry and events followed it
      assert.deepEqual(call('db:getWatchEvents', moved.id).map((e: any) => e.episode), [3], first)
      assert.deepEqual(call('db:getWatchEvents', local), [], first)
      call('db:deleteLibraryEntry', local); call('db:deleteLibraryEntry', moved.id)
    }
  })
  test('export leaves out this machine\'s sign-in tokens and TMDB key', () => {
    call('db:setAppState', 'accounts', 'local-accounts'); call('db:setAppState', 'tmdb', 'local-key'); call('db:setAppState', 'profile_export', 'kept')
    const keys = JSON.parse(call('db:exportData')).app_state.map((r: any) => r.key)
    assert.ok(keys.includes('profile_export') && !keys.includes('accounts') && !keys.includes('tmdb'), keys.join())
    assert.ok(!call('db:exportData').includes('local-key'))
    call('db:setAppState', 'accounts', '{}'); call('db:setAppState', 'tmdb', '{}')
  })
  test('import leaves this machine\'s sign-in tokens and TMDB key alone', () => {
    setAppState('accounts', 'local-accounts'); setAppState('tmdb', 'local-key') // the renderer cannot write these (main-process handlers only)
    call('db:importData', JSON.stringify({ app_state: [{ key: 'accounts', value: 'theirs' }, { key: 'tmdb', value: 'theirs' }, { key: 'profile_test', value: 'kept' }, null, 'junk'] }))
    assert.deepEqual([getAppState('accounts'), getAppState('tmdb'), call('db:getAppState', 'profile_test')], ['local-accounts', 'local-key', 'kept'])
    setAppState('accounts', '{}'); setAppState('tmdb', '{}')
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
    // "Play" never leads a movie / TV row to the player: it leads to the title's page.
    assert.equal(watchPath({ id: 7, title: 'Fight Club', title_en: null, mal_id: null, episodes_total: 1, media_type: 'movie' }, 1), '/anime/7')
    assert.equal(watchPath({ id: 8, title: 'Show', title_en: null, mal_id: null, episodes_total: 20, media_type: 'tv' }, 3), '/anime/8')
    assert.ok(watchPath({ id: 9, title: 'Anime', title_en: null, mal_id: 5, episodes_total: 12, media_type: 'anime' }, 3).startsWith('/watch/9/3?'))
    assert.ok(watchPath({ id: 9, title: 'Anime', title_en: null, mal_id: 5, episodes_total: 12 }, 3).startsWith('/watch/9/3?'))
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
    const byTitle = (t: string) => call('db:getAllAnime').find((r: any) => r.title === t)
    assert.equal(byTitle('Old backup row').media_type, 'anime')
    assert.equal(byTitle('Odd').media_type, 'anime')
  })

  await Promise.all(pending)
  tmdbPure()
  await tmdbClient()
  await tmdbDatabase(call)
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------- TMDB
// Fixtures are written from the field lists in the TMDB reference (developer.themoviedb.org: movie-details,
// tv-series-details, tv-season-details, search-multi, trending-all). No request is made to TMDB.

const MOVIE = {
  adult: false, backdrop_path: '/hZkgoQYus5vegHoetLkCJzb17zJ.jpg', belongs_to_collection: null, budget: 63000000,
  genres: [{ id: 18, name: 'Drama' }, { id: 53, name: 'Thriller' }], homepage: '', id: 550, imdb_id: 'tt0137523', origin_country: ['US'],
  original_language: 'en', original_title: 'Fight Club', overview: 'A ticking-time-bomb insomniac and a slippery soap salesman…', popularity: 61.4,
  poster_path: '/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg',
  production_companies: [{ id: 508, logo_path: '/7cxRWzi4LsVm4Utfpr1hfARNurT.png', name: 'Regency Enterprises', origin_country: 'US' }, { id: 711, logo_path: null, name: 'Fox 2000 Pictures', origin_country: 'US' }],
  production_countries: [{ iso_3166_1: 'US', name: 'United States of America' }], release_date: '1999-10-15', revenue: 100853753, runtime: 139,
  spoken_languages: [{ english_name: 'English', iso_639_1: 'en', name: 'English' }], status: 'Released', tagline: 'Mischief. Mayhem. Soap.', title: 'Fight Club',
  video: false, vote_average: 8.433, vote_count: 26280,
}
const episode = (season: number, n: number, air: string | null, extra: any = {}) => ({
  air_date: air, episode_number: n, episode_type: 'standard', id: 60000 + season * 100 + n, name: `S${season} E${n}`, overview: '', production_code: '',
  runtime: 55, season_number: season, show_id: 1399, still_path: `/still${season}x${n}.jpg`, vote_average: 8, vote_count: 10, crew: [], guest_stars: [], ...extra,
})
const TV = {
  adult: false, backdrop_path: '/2OMB0ynKlyIenMJWI2Dy9IWT4c.jpg', created_by: [], episode_run_time: [60], first_air_date: '2011-04-17',
  genres: [{ id: 10765, name: 'Sci-Fi & Fantasy' }, { id: 18, name: 'Drama' }], homepage: '', id: 1399, in_production: true, languages: ['en'], last_air_date: '2026-11-30',
  last_episode_to_air: episode(2, 4, '2026-11-30'), name: 'Game of Thrones', next_episode_to_air: episode(2, 5, '2026-12-14'),
  networks: [{ id: 49, logo_path: '/tuomPhY2UtuPTqqFnKMVHvSb724.png', name: 'HBO', origin_country: 'US' }], number_of_episodes: 6, number_of_seasons: 2,
  origin_country: ['US'], original_language: 'en', original_name: 'Game of Thrones', overview: 'Seven noble families fight for control of the mythical land of Westeros.',
  popularity: 346.1, poster_path: '/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg', production_companies: [{ id: 76043, logo_path: null, name: 'Revolution Sun Studios', origin_country: 'US' }],
  production_countries: [], seasons: [
    { air_date: '2010-12-05', episode_count: 2, id: 3627, name: 'Specials', overview: '', poster_path: null, season_number: 0, vote_average: 0 },
    { air_date: '2011-04-17', episode_count: 3, id: 3624, name: 'Season 1', overview: '', poster_path: '/s1.jpg', season_number: 1, vote_average: 8.3 },
    { air_date: '2026-11-23', episode_count: 3, id: 3625, name: 'Season 2', overview: '', poster_path: '/s2.jpg', season_number: 2, vote_average: 8.1 },
  ],
  spoken_languages: [], status: 'Returning Series', tagline: 'Winter Is Coming', type: 'Scripted', vote_average: 8.4, vote_count: 21000,
}
// Season 2 keeps counting where season 1 stopped (4, 5, 6), its last episode has no date yet.
const SEASON1 = { _id: 'a', air_date: '2011-04-17', episodes: [episode(1, 1, '2011-04-17'), episode(1, 2, '2011-04-24'), episode(1, 3, '2011-05-01')] }
const SEASON2 = { _id: 'b', air_date: '2026-11-23', episodes: [episode(2, 4, '2026-11-30'), episode(2, 5, '2026-12-14'), episode(2, 6, null, { still_path: null, runtime: null })] }
const TODAY = '2026-12-07'

function tmdbPure() {
  console.log('\n[TMDB → row mapping]')
  test('a movie', () => {
    assert.deepEqual(mapMovie(MOVIE, TODAY), {
      release: '1999-10-15',
      row: {
        media_type: 'movie', tmdb_id: 550, title: 'Fight Club', title_en: null, title_jp: null, original_language: 'en',
        cover_url: 'https://image.tmdb.org/t/p/w500/pB8BM7pdSp6B6Ih7QZ4DrQ3PmJK.jpg', banner_url: 'https://image.tmdb.org/t/p/w1280/hZkgoQYus5vegHoetLkCJzb17zJ.jpg',
        synopsis: MOVIE.overview, mean_score: 84, episodes_total: 1, format: 'MOVIE', airing_status: 'FINISHED', season_year: 1999,
        studio: 'Regency Enterprises', genres: '["Drama","Thriller"]', duration: 139,
      },
    })
  })
  test('movie status: released / upcoming / cancelled, and a missing status falls back to the release date', () => {
    const st = (o: any) => mapMovie({ ...MOVIE, ...o }, TODAY)!.row.airing_status
    assert.equal(st({ status: 'Post Production', release_date: '2027-05-01' }), 'NOT_YET_RELEASED')
    assert.equal(st({ status: 'Rumored', release_date: '' }), 'NOT_YET_RELEASED')
    assert.equal(st({ status: 'Canceled' }), 'CANCELLED')
    assert.equal(st({ status: undefined, release_date: '2020-01-01' }), 'FINISHED')
    assert.equal(st({ status: undefined, release_date: '2027-01-01' }), 'NOT_YET_RELEASED')
    assert.equal(st({ status: 42, release_date: null }), 'NOT_YET_RELEASED')
  })
  test('an original title in another language is kept as the second title', () => {
    const m = mapMovie({ ...MOVIE, title: 'Spirited Away', original_title: '千と千尋の神隠し' }, TODAY)!.row
    assert.deepEqual([m.title, m.title_jp], ['Spirited Away', '千と千尋の神隠し'])
    assert.equal(mapMovie({ ...MOVIE, title: '', original_title: 'Only original' }, TODAY)!.row.title, 'Only original')
  })
  test('a Tamil movie is dated by its release in India: cinema first, else digital; other countries and other films are not', () => {
    const rd = (...countries: [string, [number, string][]][]) => ({ results: countries.map(([c, d]) => ({ iso_3166_1: c, release_dates: d.map(([type, release_date]) => ({ type, release_date })) })) })
    const VIKRAM = { ...MOVIE, original_language: 'ta', title: 'Vikram', original_title: 'விக்ரம்', status: 'Released', release_date: '2026-12-10',
      release_dates: rd(['US', [[3, '2026-12-10T00:00:00.000Z']]], ['IN', [[4, '2027-01-20T00:00:00.000Z'], [3, '2026-12-12T00:00:00.000Z'], [1, '2026-11-01T00:00:00.000Z']]]) }
    assert.equal(indiaRelease(VIKRAM), '2026-12-12') // a premiere (type 1) does not count, cinema before digital
    assert.equal(indiaRelease({ release_dates: rd(['IN', [[4, '2026-12-20T00:00:00.000Z']]]) }), '2026-12-20')
    assert.equal(indiaRelease({ release_dates: rd(['US', [[3, '2026-12-10T00:00:00.000Z']]]) }), null)
    for (const junk of [null, {}, { release_dates: 'x' }, { release_dates: { results: [{ iso_3166_1: 'IN', release_dates: [{ type: 3, release_date: 'soon' }] }] } }]) assert.equal(indiaRelease(junk), null)
    // Out in the US on the 10th, in Indian cinemas on the 12th: upcoming on the 11th, though TMDB says "Released".
    const m = mapMovie(VIKRAM, TODAY.replace('12-07', '12-11'))!
    assert.deepEqual([m.release, m.row.airing_status, m.row.original_language, m.row.title_jp], ['2026-12-12', 'NOT_YET_RELEASED', 'ta', 'விக்ரம்'])
    assert.equal(mapMovie(VIKRAM, '2026-12-13')!.row.airing_status, 'FINISHED')
    assert.equal(mapMovie({ ...VIKRAM, status: 'Canceled' }, '2026-12-13')!.row.airing_status, 'CANCELLED')
    assert.equal(mapMovie({ ...VIKRAM, original_language: 'en' }, '2026-12-11')!.release, '2026-12-10') // not Tamil: TMDB's own date
    assert.equal(mapMovie({ ...MOVIE, original_language: 'tamil' }, TODAY)!.row.original_language, '') // not a two-letter code: asked, none (never fetched again for it)
  })
  test('title page: movies / TV (Tamil too) show the English title only; anime keeps romaji and Japanese', () => {
    assert.equal(secondaryTitle({ title: 'Vikram', title_en: null, title_jp: 'விக்ரம்', media_type: 'movie' }), '')
    assert.equal(secondaryTitle({ title: 'Vikram', title_en: 'Vikram (2022)', title_jp: 'விக்ரம்', media_type: 'movie' }), '')
    assert.equal(secondaryTitle({ title: 'Squid Game', title_en: 'X', title_jp: '오징어 게임', media_type: 'tv' }), '')
    assert.equal(secondaryTitle({ title: 'Sousou no Frieren', title_en: 'Frieren', title_jp: '葬送のフリーレン', media_type: 'anime' }), 'Sousou no Frieren · 葬送のフリーレン')
    assert.equal(secondaryTitle({ title: 'Frieren', title_en: null, title_jp: null, media_type: null }), '') // anime with nothing more to say
  })
  test('a TV show: one row for the whole show, specials not counted', () => {
    assert.deepEqual(mapTv(TV), {
      seasons: [{ season: 1, count: 3 }, { season: 2, count: 3 }],
      row: {
        media_type: 'tv', tmdb_id: 1399, title: 'Game of Thrones', title_en: null, title_jp: null, original_language: 'en',
        cover_url: 'https://image.tmdb.org/t/p/w500/1XS1oqL89opfnbLl8WnZY1O1uJx.jpg', banner_url: 'https://image.tmdb.org/t/p/w1280/2OMB0ynKlyIenMJWI2Dy9IWT4c.jpg',
        synopsis: TV.overview, mean_score: 84, format: 'TV', episodes_total: 6, airing_status: 'RELEASING', season_year: 2011,
        studio: 'HBO', genres: '["Sci-Fi & Fantasy","Drama"]', duration: 60,
      },
    })
  })
  test('TV status: ended / cancelled / running / not started; runtime and studio fall back', () => {
    const row = (o: any) => mapTv({ ...TV, ...o })!.row
    assert.equal(row({ status: 'Ended' }).airing_status, 'FINISHED')
    assert.equal(row({ status: 'Canceled' }).airing_status, 'CANCELLED')
    assert.equal(row({ status: 'In Production', last_episode_to_air: null }).airing_status, 'NOT_YET_RELEASED')
    assert.equal(row({ status: 'Planned', last_episode_to_air: { air_date: 'soon' } }).airing_status, 'NOT_YET_RELEASED')
    assert.equal(row({ status: 'Some New Word' }).airing_status, 'RELEASING')
    assert.equal(row({ episode_run_time: [] }).duration, 55) // from the last episode
    assert.equal(row({ episode_run_time: [], last_episode_to_air: null }).duration, null)
    assert.equal(row({ networks: [] }).studio, 'Revolution Sun Studios')
    assert.equal(row({ seasons: undefined }).episodes_total, 6) // number_of_episodes when there is no season list
  })
  test('search / trending items: movies and shows are kept with their type, people and adult titles are dropped', () => {
    const m = mapListItem({ media_type: 'movie', id: 550, title: 'Fight Club', original_title: 'Fight Club', poster_path: '/p.jpg', backdrop_path: null, overview: 'x', release_date: '1999-10-15', vote_average: 8.4, genre_ids: [18], adult: false })!
    assert.deepEqual([m.media_type, m.tmdb_id, m.title, m.cover_url, m.season_year, m.mean_score, m.format, m.episodes_total], ['movie', 550, 'Fight Club', 'https://image.tmdb.org/t/p/w500/p.jpg', 1999, 84, 'MOVIE', 1])
    const t = mapListItem({ media_type: 'tv', id: 1399, name: 'Game of Thrones', original_name: 'Game of Thrones', first_air_date: '2011-04-17', vote_average: 0 })!
    assert.deepEqual([t.media_type, t.title, t.season_year, t.mean_score, t.format, t.episodes_total], ['tv', 'Game of Thrones', 2011, null, 'TV', null])
    assert.equal(mapListItem({ media_type: 'person', id: 287, name: 'Brad Pitt' }), null)
    assert.equal(mapListItem({ media_type: 'movie', id: 9, title: 'X', adult: true }), null)
    assert.equal(mapListItem({ id: 9, title: 'No type' }), null)
    assert.equal(mapListItem({ id: 9, name: 'Typed by the endpoint' }, 'tv')!.media_type, 'tv')
  })

  console.log('\n[TMDB answers are not trusted]')
  test('image paths only ever become image.tmdb.org URLs', () => {
    for (const bad of ['//evil.example/x.jpg', 'https://evil.example/x.jpg', 'javascript:alert(1)', '/../../etc/passwd', '/a/b.jpg', '/x.jpg?cb=1', '/x.jpg#', '/x.svg', '/x.jpg" onerror="alert(1)', 'x.jpg', '', null, 7, {}, ['/x.jpg'], '/' + 'a'.repeat(500) + '.jpg'])
      assert.equal(image(bad, 'w500'), null, JSON.stringify(bad))
    assert.equal(image('/aB3_-x.jpg', 'w300'), 'https://image.tmdb.org/t/p/w300/aB3_-x.jpg')
    const m = mapMovie({ ...MOVIE, poster_path: '//evil.example/x.jpg', backdrop_path: { toString: () => '/x.jpg' } }, TODAY)!.row
    assert.deepEqual([m.cover_url, m.banner_url], [null, null])
  })
  test('ids, numbers and dates outside their range are dropped; a title without a usable id or name is refused', () => {
    for (const id of ['550', 0, -1, 1.5, NaN, Infinity, 1e12, null, undefined, {}, [550]]) assert.equal(mapMovie({ ...MOVIE, id }, TODAY), null, String(id))
    assert.equal(mapMovie({ ...MOVIE, title: 5, original_title: null }, TODAY), null)
    assert.equal(mapMovie({ ...MOVIE, title: '   ', original_title: '' }, TODAY), null)
    assert.equal(mapMovie({ ...MOVIE, adult: true }, TODAY), null)
    const m = mapMovie({ ...MOVIE, runtime: -5, vote_average: 99, release_date: '2026-02-30', overview: 12, genres: 'Drama', production_companies: [{ name: 7 }, null, 'x'] }, TODAY)!
    assert.deepEqual([m.row.duration, m.row.mean_score, m.release, m.row.season_year, m.row.synopsis, m.row.genres, m.row.studio], [null, null, null, null, null, null, null])
    assert.equal(mapMovie({ ...MOVIE, runtime: 1e9 }, TODAY)!.row.duration, null)
    assert.equal(mapMovie({ ...MOVIE, runtime: '139' }, TODAY)!.row.duration, null)
    for (const d of ['1999-13-01', '99-10-15', '1999-10-15T00:00:00Z', '0000-00-00', '9999-01-01', 19991015, null]) assert.equal(day(d), null, String(d))
    assert.equal(day('2024-02-29'), '2024-02-29')
  })
  test('strings are trimmed to a sane length; lists are capped', () => {
    const m = mapMovie({ ...MOVIE, title: 'x'.repeat(5000), overview: 'y'.repeat(50_000), genres: Array.from({ length: 500 }, (_, i) => ({ name: `g${i}` })) }, TODAY)!.row
    assert.equal(m.title.length, 300); assert.equal(m.synopsis!.length, 5000); assert.equal(JSON.parse(m.genres!).length, 30)
    assert.equal(seasonCounts({ seasons: Array.from({ length: 5000 }, (_, i) => ({ season_number: i + 1, episode_count: 1 })) }).length, 200)
  })
  test('nothing usable in → null out, never a throw', () => {
    for (const junk of [null, undefined, 'x', 5, [], { id: 1 }, { results: 'no' }]) {
      assert.equal(mapMovie(junk, TODAY), null); assert.equal(mapTv(junk), null); assert.equal(mapListItem(junk), null)
      assert.deepEqual(mapSeason(junk, 1), { season: 1, episodes: [] }); assert.deepEqual(seasonCounts(junk), [])
    }
  })
  test('season counts: specials, duplicates, bad numbers are left out; sorted', () => {
    assert.deepEqual(seasonCounts({ seasons: [{ season_number: 3, episode_count: 8 }, { season_number: 0, episode_count: 9 }, { season_number: 1, episode_count: 10 }, { season_number: 1, episode_count: 99 },
      { season_number: -1, episode_count: 3 }, { season_number: 2, episode_count: -1 }, { season_number: '4', episode_count: 4 }, null] }), [{ season: 1, count: 10 }, { season: 3, count: 8 }])
  })
  test('a season: one entry per episode number, in order, every field checked', () => {
    const s = mapSeason({ episodes: [episode(1, 2, '2011-04-24'), episode(1, 1, '2011-04-17', { name: 'Winter Is Coming' }), episode(1, 2, '2099-01-01', { name: 'dup' }),
      { episode_number: 'x' }, null, episode(1, 3, 'tba', { still_path: 'http://evil.example/s.jpg', runtime: 0, name: 9 })] }, 1)
    assert.deepEqual(s.episodes.map(e => e.episode), [1, 2, 3])
    assert.deepEqual(s.episodes[0], { episode: 1, name: 'Winter Is Coming', air: '2011-04-17', still: 'https://image.tmdb.org/t/p/w300/still1x1.jpg', runtime: 55 })
    assert.equal(s.episodes[1].name, 'S1 E2')
    assert.deepEqual(s.episodes[2], { episode: 3, name: null, air: null, still: null, runtime: null })
  })

  console.log('\n[SxxEyy ↔ absolute episode number]')
  const s1 = mapSeason(SEASON1, 1), s2 = mapSeason(SEASON2, 2)
  const flat = flattenSeasons([s2, mapSeason({ episodes: [episode(0, 1, '2010-12-05'), episode(0, 2, '2012-01-01')] }, 0), s1])
  test('specials are not counted; seasons are put in order', () => {
    assert.equal(flat.length, 6)
    assert.deepEqual(flat.map(e => [e.number, e.season, e.episode]), [[1, 1, 1], [2, 1, 2], [3, 1, 3], [4, 2, 4], [5, 2, 5], [6, 2, 6]])
  })
  test('both directions, and nothing for an episode the show does not have', () => {
    assert.equal(absoluteOf(flat, 1, 3), 3); assert.equal(absoluteOf(flat, 2, 4), 4); assert.equal(absoluteOf(flat, 2, 6), 6)
    assert.equal(absoluteOf(flat, 2, 1), null); assert.equal(absoluteOf(flat, 0, 1), null); assert.equal(absoluteOf(flat, 3, 1), null)
    assert.deepEqual(seasonEpisodeOf(flat, 1), { season: 1, episode: 1 }); assert.deepEqual(seasonEpisodeOf(flat, 5), { season: 2, episode: 5 })
    for (const n of [0, 7, -1, 1.5, NaN]) assert.equal(seasonEpisodeOf(flat, n), null, String(n))
    for (const e of flat) assert.equal(absoluteOf(flat, e.season, e.episode), e.number)
  })
  test('numbering that restarts each season, a missing season and skipped numbers', () => {
    const sx = (season: number, nums: number[]) => mapSeason({ episodes: nums.map(n => episode(season, n, '2020-01-01')) }, season)
    const f = flattenSeasons([sx(1, [1, 2, 4]), sx(3, [1, 2]), sx(5, [0, 1])]) // no episode 3, no seasons 2 and 4, an "episode 0"
    assert.deepEqual(f.map(e => `${e.number}=S${e.season}E${e.episode}`), ['1=S1E1', '2=S1E2', '3=S1E4', '4=S3E1', '5=S3E2', '6=S5E0', '7=S5E1'])
    assert.equal(absoluteOf(f, 3, 2), 5); assert.equal(absoluteOf(f, 1, 3), null); assert.deepEqual(seasonEpisodeOf(f, 6), { season: 5, episode: 0 })
    assert.deepEqual(flattenSeasons([]), [])
  })
  test('how many episodes are out: from the day after the listed date; undated and future ones are not', () => {
    assert.equal(OUT_AFTER_DAYS, 1)
    assert.deepEqual([outDay('2026-12-14'), outDay('2026-12-31'), outDay('2024-02-28')], ['2026-12-15', '2027-01-01', '2024-02-29'])
    assert.equal(airedCount(flat, TODAY), 4)
    assert.equal(airedCount(flat, '2026-12-14'), 4) // the listed date is the origin country's: not out yet for someone ahead of it
    assert.equal(airedCount(flat, '2026-12-15'), 5)
    assert.equal(airedCount(flat, '2011-04-17'), 0)
    assert.equal(airedCount(flat, '2011-04-18'), 1)
    const st = (release_date: string) => mapMovie({ ...MOVIE, status: undefined, release_date }, TODAY)!.row.airing_status
    assert.deepEqual([st(TODAY), st('2026-12-06')], ['NOT_YET_RELEASED', 'FINISHED']) // the same rule for a movie without a status
    assert.equal(airedCount(flat, '2030-01-01'), 5) // the undated one never counts
    assert.equal(airedCount(flat, '2011-04-20'), 1)
    assert.equal(airedCount(flat, '2000-01-01'), 0)
    assert.equal(airedCount([], TODAY), 0)
  })
  test('schedule rows: the latest episode that is out and each dated one to come, at the start of the day it counts as out', () => {
    const rows = scheduleRows(flat, TODAY)
    assert.deepEqual(rows.map(r => r.episode), [4, 5])
    assert.equal(rows[1].airing_at, new Date(2026, 11, 15).toISOString())
    // One "out" instant: at every moment the stored time (what Up Next and the title page compare with now) and the
    // day comparison the main process makes (aired counts, notifications) give the same answer.
    for (const now of [new Date(2026, 11, 14, 23, 59), new Date(2026, 11, 15, 0, 0), new Date(2026, 11, 15, 0, 1), new Date(2026, 11, 15, 11, 0), new Date(2026, 11, 15, 13, 0)]) {
      const byDay = airedCount(flat, `${now.getFullYear()}-${now.getMonth() + 1}-${String(now.getDate()).padStart(2, '0')}`)
      const byTime = latestAired({ id: 1, episodes_total: 6, airing_status: 'RELEASING', media_type: 'tv' } as any, scheduleRows(flat, '2026-12-01').map(r => ({ anime_id: 1, ...r })), now.getTime())
      assert.equal(byTime, byDay, now.toString())
    }
    assert.equal(new Date(airingAt('2026-12-14')).getDate(), 15)
    assert.deepEqual(scheduleRows(flat, '2026-12-14').map(r => r.episode), [4, 5]) // episode 5 is still "to come" on its listed date
    assert.deepEqual(scheduleRows(flat, '2026-12-15').map(r => r.episode), [5])
    assert.deepEqual(scheduleRows(flat, '2000-01-01').map(r => r.episode), [1, 2, 3, 4, 5])
    assert.deepEqual(scheduleRows([], TODAY), [])
  })
}

function stubFetch(routes: Record<string, any>) {
  const calls: { url: string; path: string; headers: Record<string, string>; signal: AbortSignal }[] = []
  const fetch = async (url: string, init: any) => {
    const path = new URL(url).pathname.replace('/3', '')
    calls.push({ url, path, ...init })
    const r = routes[path]
    if (r === 'throw') throw new Error(`connect ECONNREFUSED ${url}`)
    if (r === 'html') return { ok: true, status: 200, json: async () => { throw new Error('Unexpected token <') } }
    if (r === undefined || typeof r === 'number') return { ok: false, status: r ?? 404, json: async () => ({ status_message: 'x' }) }
    return { ok: true, status: 200, json: async () => r }
  }
  return { fetch, calls }
}
const V3_KEY = '0123456789abcdef0123456789abcdef'
const reason = async (p: Promise<unknown>) => { try { await p } catch (e) { return e instanceof TmdbError ? e.reason : `other: ${e}` } return 'no error' }

async function tmdbClient() {
  console.log('\n[TMDB client (stubbed fetch)]')
  const results = { page: 1, total_pages: 3, total_results: 50, results: [
    { media_type: 'movie', id: 550, title: 'Fight Club', release_date: '1999-10-15', adult: false },
    { media_type: 'person', id: 287, name: 'Brad Pitt' },
    { media_type: 'tv', id: 1399, name: 'Game of Thrones', first_air_date: '2011-04-17' },
  ] }
  const run = (name: string, fn: () => Promise<void>) => fn().then(() => { passed++; console.log(`  ✓ ${name}`) }, e => { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) })

  await run('without a key nothing is requested', async () => {
    const s = stubFetch({})
    const api = createTmdb({ fetch: s.fetch, key: () => null })
    assert.equal(await reason(api.search('matrix')), 'no-key')
    assert.equal(await reason(api.movie(550)), 'no-key')
    assert.equal(s.calls.length, 0)
  })
  await run('a v3 key goes in the query, a read access token in the Authorization header; every request has a time limit', async () => {
    const s = stubFetch({ '/movie/550': MOVIE })
    await createTmdb({ fetch: s.fetch, key: () => V3_KEY }).movie(550)
    const u = new URL(s.calls[0].url)
    assert.equal(u.origin + u.pathname, 'https://api.themoviedb.org/3/movie/550')
    assert.equal(u.searchParams.get('api_key'), V3_KEY)
    assert.equal(s.calls[0].headers.Authorization, undefined)
    assert.ok(s.calls[0].signal instanceof AbortSignal)
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${'a'.repeat(120)}.${'b'.repeat(43)}`
    const s2 = stubFetch({ '/movie/550': MOVIE })
    await createTmdb({ fetch: s2.fetch, key: () => jwt }).movie(550)
    assert.equal(s2.calls[0].headers.Authorization, `Bearer ${jwt}`)
    assert.ok(!s2.calls[0].url.includes('api_key') && !s2.calls[0].url.includes(jwt))
  })
  await run('errors are told apart, and never carry the key', async () => {
    const s = stubFetch({ '/movie/1': 401, '/movie/2': 404, '/movie/3': 429, '/movie/4': 500, '/movie/5': 'throw', '/movie/6': 'html', '/movie/7': { id: 'junk' }, '/search/multi': { results: 'no' } })
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
    assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6, 7].map(i => reason(api.movie(i)))), ['bad-key', 'not-found', 'rate-limit', 'network', 'network', 'bad-response', 'bad-response'])
    assert.equal(await reason(api.search('x')), 'bad-response')
    for (const i of [1, 2, 3, 4, 5, 6, 7]) await api.movie(i).catch(e => assert.ok(!String(e.message).includes(V3_KEY), e.message))
  })
  await run('search: movies and shows together or one type; people are dropped; the query is sent as a parameter', async () => {
    const s = stubFetch({ '/search/multi': results, '/search/tv': { page: 3, total_pages: 3, results: [{ id: 1399, name: 'Game of Thrones' }] } })
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
    const r = await api.search('  fight & club?page=9  ')
    assert.deepEqual(r.items.map(i => [i.media_type, i.tmdb_id]), [['movie', 550], ['tv', 1399]])
    assert.equal(r.hasNext, true)
    const u = new URL(s.calls[0].url)
    assert.deepEqual([u.searchParams.get('query'), u.searchParams.get('include_adult'), u.searchParams.get('page')], ['fight & club?page=9', 'false', '1'])
    const tv = await api.search('thrones', 'tv', 3)
    assert.deepEqual([tv.items[0].media_type, tv.hasNext], ['tv', false])
    assert.equal(new URL(s.calls[1].url).searchParams.get('page'), '3')
    await api.search('thrones', 'tv', -4 as any).catch(() => {})
    assert.equal(new URL(s.calls[2].url).searchParams.get('page'), '1')
  })
  await run('browse: trending (all / one type) and popular use the documented paths', async () => {
    const s = stubFetch({ '/trending/all/week': results, '/trending/movie/week': results, '/tv/popular': results, '/movie/popular': results })
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
    await api.browse('trending'); await api.browse('trending', 'movie'); await api.browse('popular', 'tv'); await api.browse('popular', 'movie', 2)
    assert.deepEqual(s.calls.map(c => c.path), ['/trending/all/week', '/trending/movie/week', '/tv/popular', '/movie/popular'])
    // There is no "popular, all types" list: asking for it is refused, not answered with a different list.
    assert.equal(await reason(api.browse('popular')), 'not-found')
    assert.equal(await reason(api.browse('popular', '')), 'not-found')
    assert.equal(s.calls.length, 4)
  })
  await run('browse: new, upcoming, one genre and related titles; list entries carry release date, votes and genres', async () => {
    const one = { page: 1, total_pages: 1, results: [{ id: 9, title: 'Soon', release_date: '2027-01-02', vote_count: 120, vote_average: 7.1, genre_ids: [28, 'x', 878], original_language: 'en' }] }
    const s = stubFetch({ '/tv/on_the_air': one, '/discover/movie': one, '/discover/tv': one, '/movie/9/recommendations': one, '/tv/9/similar': one })
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
    const r = await api.browse('new', 'movie', 1, undefined, '2026-12-11')
    assert.deepEqual([r.items[0].release_date, r.items[0].votes, r.items[0].genre_ids, r.items[0].mean_score], ['2027-01-02', 120, [28, 878], 71])
    await api.browse('new', 'tv'); await api.browse('upcoming', 'movie', 1, undefined, '2026-12-11'); await api.browse('genre', 'tv', 1, 18)
    await api.related('movie', 9, 'recommendations'); await api.related('tv', 9, 'similar')
    assert.deepEqual(s.calls.map(c => c.path), ['/discover/movie', '/tv/on_the_air', '/discover/movie', '/discover/tv', '/movie/9/recommendations', '/tv/9/similar'])
    const q = (i: number, k: string) => new URL(s.calls[i].url).searchParams.get(k)
    // new + upcoming movies: Tamil or English only
    assert.deepEqual([q(0, 'with_original_language'), q(0, 'primary_release_date.gte'), q(0, 'primary_release_date.lte')], ['en|ta', '2026-10-27', '2026-12-11'])
    assert.deepEqual([q(2, 'with_original_language'), q(2, 'primary_release_date.gte'), q(2, 'primary_release_date.lte'), q(3, 'with_genres')], ['en|ta', '2026-12-12', '2027-06-09', '18'])
    assert.deepEqual(await Promise.all([reason(api.browse('upcoming', 'tv')), reason(api.browse('genre', 'movie')), reason(api.browse('new'))]), ['not-found', 'not-found', 'not-found'])
    assert.equal(s.calls.length, 6)
  })
  await run('Tamil lists: TMDB discover with original language ta; new / upcoming dated in India, by popularity', async () => {
    const s = stubFetch({ '/discover/movie': results, '/discover/tv': { page: 1, total_pages: 1, results: [{ id: 1, name: 'ஒரு தொடர்', original_language: 'ta' }] } })
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
    await api.tamil('popular'); await api.tamil('new', 1, '2026-12-11'); await api.tamil('upcoming', 2, '2026-12-11')
    const tv = await api.tamil('tv')
    const q = (i: number) => Object.fromEntries([...new URL(s.calls[i].url).searchParams].filter(([k]) => k !== 'api_key' && k !== 'language'))
    const common = { with_original_language: 'ta', sort_by: 'popularity.desc', include_adult: 'false' }
    assert.deepEqual(s.calls.map(c => c.path), ['/discover/movie', '/discover/movie', '/discover/movie', '/discover/tv'])
    assert.deepEqual(q(0), { ...common, page: '1' })
    assert.deepEqual(q(1), { ...common, page: '1', region: 'IN', with_release_type: '3|2|4', 'release_date.gte': '2026-10-12', 'release_date.lte': '2026-12-11' })
    assert.deepEqual(q(2), { ...common, page: '2', region: 'IN', with_release_type: '3|2', 'release_date.gte': '2026-12-12', 'release_date.lte': '2027-06-09' })
    assert.deepEqual([tv.items[0].media_type, tv.items[0].title, tv.items[0].original_language], ['tv', 'ஒரு தொடர்', 'ta']) // Tamil script is kept as it is
  })
  await run('a movie is asked for with its release dates (India\'s date for a Tamil film)', async () => {
    const s = stubFetch({ '/movie/550': MOVIE })
    await createTmdb({ fetch: s.fetch, key: () => V3_KEY }).movie(550)
    assert.equal(new URL(s.calls[0].url).searchParams.get('append_to_response'), 'release_dates')
  })
  await run('answers are cached for ten minutes', async () => {
    const s = stubFetch({ '/movie/550': MOVIE, '/tv/1399/season/1': SEASON1 })
    let t = 1_000_000
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY, now: () => t })
    await api.movie(550); await api.movie(550); await api.season(1399, 1)
    assert.equal(s.calls.length, 2)
    t += 9 * 60_000; await api.movie(550); assert.equal(s.calls.length, 2)
    t += 2 * 60_000; await api.movie(550); assert.equal(s.calls.length, 3)
    api.clear(); await api.movie(550); assert.equal(s.calls.length, 4)
  })
  await run('a failed request is not cached', async () => {
    const routes: Record<string, any> = { '/movie/550': 500 }
    const s = stubFetch(routes)
    const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
    assert.equal(await reason(api.movie(550)), 'network')
    routes['/movie/550'] = MOVIE
    assert.equal((await api.movie(550)).row.title, 'Fight Club')
  })
}

async function tmdbDatabase(call: (name: string, ...args: any[]) => any) {
  console.log('\n[Saving TMDB titles]')
  const run = (name: string, fn: () => Promise<void>) => fn().then(() => { passed++; console.log(`  ✓ ${name}`) }, e => { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) })
  const routes: Record<string, any> = { '/movie/550': MOVIE, '/tv/1399': TV, '/tv/1399/season/1': SEASON1, '/tv/1399/season/2': SEASON2 }
  const s = stubFetch(routes)
  const api = createTmdb({ fetch: s.fetch, key: () => V3_KEY })
  const schedule = (id: number) => call('db:getAiringSchedule', '1900-01-01', '2200-01-01').filter((r: any) => r.anime_id === id)
  /** Make a saved row look as if it was last refreshed long ago. */
  const age = (id: number) => call('db:importData', JSON.stringify({ anime: [{ ...call('db:getAnime', id), updated_at: '2020-01-01 00:00:00' }] }))
  let movieId = 0, tvId = 0

  await run('a movie: the row, and its release date in the schedule', async () => {
    movieId = await saveTitle(api, 'movie', 550, TODAY)
    const row = call('db:getAnime', movieId)
    assert.deepEqual([row.media_type, row.tmdb_id, row.title, row.episodes_total, row.airing_status, row.duration, row.anilist_id, row.mal_id], ['movie', 550, 'Fight Club', 1, 'FINISHED', 139, null, null])
    assert.deepEqual(schedule(movieId).map((r: any) => [r.episode, r.airing_at, r.anime.media_type]), [[1, airingAt('1999-10-15'), 'movie']])
  })
  await run('ensure: a recently saved title is returned without asking TMDB again; an old one is refreshed', async () => {
    const before = s.calls.length
    assert.equal(await ensureTitle(api, 'movie', 550), movieId)
    assert.equal(s.calls.length, before)
    age(movieId); api.clear()
    assert.equal(await ensureTitle(api, 'movie', 550), movieId)
    assert.equal(s.calls.length, before + 1)
  })
  await run('ensure: when the refresh fails the saved row is still returned; an unknown title fails', async () => {
    age(movieId); api.clear(); routes['/movie/550'] = 500
    assert.equal(await ensureTitle(api, 'movie', 550), movieId)
    assert.equal(call('db:getAnime', movieId).title, 'Fight Club')
    routes['/movie/550'] = MOVIE
    assert.equal(await reason(ensureTitle(api, 'movie', 999)), 'not-found')
    assert.equal(call('db:getAllAnime').filter((r: any) => r.tmdb_id === 999).length, 0)
  })
  await run('a movie whose release date moves has one row with the new date; a withdrawn date leaves none', async () => {
    api.clear(); routes['/movie/550'] = { ...MOVIE, release_date: '2027-03-05', status: 'Post Production' }
    await saveTitle(api, 'movie', 550, TODAY)
    assert.deepEqual(schedule(movieId).map((r: any) => [r.episode, r.airing_at]), [[1, airingAt('2027-03-05')]])
    assert.equal(call('db:getAnime', movieId).airing_status, 'NOT_YET_RELEASED')
    api.clear(); routes['/movie/550'] = { ...MOVIE, release_date: '', status: 'Canceled' }
    await saveTitle(api, 'movie', 550, TODAY)
    assert.deepEqual(schedule(movieId), [])
    api.clear(); routes['/movie/550'] = MOVIE
    await saveTitle(api, 'movie', 550, TODAY)
    assert.deepEqual(schedule(movieId).map((r: any) => r.airing_at), [airingAt('1999-10-15')])
  })
  await run('a TV show: one row, episode count from the real episode lists, seasons saved, schedule rows by absolute number', async () => {
    tvId = await saveTitle(api, 'tv', 1399, TODAY)
    const row = call('db:getAnime', tvId)
    assert.deepEqual([row.media_type, row.tmdb_id, row.episodes_total, row.airing_status, row.duration, row.studio], ['tv', 1399, 6, 'RELEASING', 60, 'HBO'])
    assert.deepEqual(flattenSeasons(loadSeasons(1399)).map(e => e.number), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(schedule(tvId).map((r: any) => r.episode), [4, 5]) // S02E04 is out, S02E05 is next; the undated one is not scheduled
    assert.equal(call('db:getAllAnime').filter((r: any) => r.tmdb_id === 1399).length, 1)
  })
  await run('refreshing a show asks only for the season still running; a moved air date replaces the old one', async () => {
    api.clear()
    const before = s.calls.length
    routes['/tv/1399/season/2'] = { ...SEASON2, episodes: [episode(2, 4, '2026-11-30'), episode(2, 5, '2026-12-21'), episode(2, 6, '2026-12-28')] }
    assert.equal(await saveTitle(api, 'tv', 1399, TODAY), tvId)
    assert.deepEqual(s.calls.slice(before).map(c => c.path), ['/tv/1399', '/tv/1399/season/2'])
    assert.deepEqual(schedule(tvId).map((r: any) => [r.episode, r.airing_at]), [[4, airingAt('2026-11-30')], [5, airingAt('2026-12-21')], [6, airingAt('2026-12-28')]])
  })
  await run('an episode TMDB removed leaves the schedule on the next refresh; other titles\' rows are untouched', async () => {
    api.clear()
    routes['/tv/1399/season/2'] = { ...SEASON2, episodes: [episode(2, 4, '2026-11-30'), episode(2, 5, '2026-12-21')] } // episode 6 is gone
    routes['/tv/1399'] = { ...TV, seasons: TV.seasons.map(x => x.season_number === 2 ? { ...x, episode_count: 2 } : x) }
    await saveTitle(api, 'tv', 1399, TODAY)
    assert.deepEqual(schedule(tvId).map((r: any) => r.episode), [4, 5])
    assert.equal(call('db:getAnime', tvId).episodes_total, 5)
    assert.deepEqual(schedule(movieId).map((r: any) => r.episode), [1])
    // back to three episodes for the tests below
    api.clear(); routes['/tv/1399'] = TV
    routes['/tv/1399/season/2'] = { ...SEASON2, episodes: [episode(2, 4, '2026-11-30'), episode(2, 5, '2026-12-21'), episode(2, 6, '2026-12-28')] }
    await saveTitle(api, 'tv', 1399, TODAY)
    assert.deepEqual(schedule(tvId).map((r: any) => r.episode), [4, 5, 6])
  })
  await run('a show whose seasons cannot be fetched is not saved at all', async () => {
    routes['/tv/77'] = { ...TV, id: 77, name: 'Broken' }; routes['/tv/77/season/1'] = SEASON1; routes['/tv/77/season/2'] = 500
    assert.equal(await reason(saveTitle(api, 'tv', 77, TODAY)), 'network')
    assert.equal(call('db:getAllAnime').filter((r: any) => r.tmdb_id === 77).length, 0)
    assert.deepEqual(loadSeasons(77), [])
  })
  await run('Up Next: a show you are watching is ready while an aired episode is unwatched, and waits for the next air date after that', async () => {
    const now = Date.parse(airingAt(TODAY)) + 3_600_000
    const up = (progress: number) => {
      call('db:upsertLibraryEntry', { anime_id: tvId, my_status: 'watching', progress })
      const lib = call('db:getLibrary'), rows = call('db:getAiringSchedule', '1900-01-01', '2200-01-01')
      return computeUpNext(lib, rows, now)
    }
    const behind = up(2)
    assert.deepEqual(behind.ready.filter(r => r.anime.id === tvId).map(r => [r.nextEp, r.aired, r.behind]), [[3, 4, 2]])
    const caught = up(4)
    assert.equal(caught.ready.some(r => r.anime.id === tvId), false)
    assert.deepEqual(caught.waiting.filter(w => w.anime.id === tvId).map(w => [w.nextEp, w.airsAt]), [[5, Date.parse(airingAt('2026-12-21'))]])
    assert.equal(call('db:getLibraryEntry', tvId).my_status, 'watching') // still running: not completed by catching up
  })
  await run('library sync: unfinished titles are refreshed (not more than once in six hours), finished ones are left alone', async () => {
    call('db:upsertLibraryEntry', { anime_id: movieId, my_status: 'plan_to_watch' })
    api.clear()
    let before = s.calls.length
    assert.equal((await syncLibrary(api, TODAY)).synced, 0) // the show was refreshed a moment ago, the movie is released
    assert.equal(s.calls.length, before)
    age(tvId); age(movieId)
    // Listed for yesterday = out today (OUT_AFTER_DAYS); one listed for today is not announced yet.
    routes['/tv/1399/season/2'] = { ...SEASON2, episodes: [episode(2, 4, '2026-11-30'), episode(2, 5, '2026-12-06'), episode(2, 6, TODAY)] }
    const r = await syncLibrary(api, TODAY)
    assert.equal(r.synced, 1)
    assert.deepEqual(s.calls.slice(before).map(c => c.path), ['/tv/1399', '/tv/1399/season/2'])
    assert.deepEqual(r.notifications, [{ title: 'New Episode', body: 'Game of Thrones S02E05 is out', animeId: tvId }])
  })
  await run('library sync: a finished title saved before original languages were kept learns it once', async () => {
    call('db:importData', JSON.stringify({ anime: [{ ...call('db:getAnime', movieId), original_language: null }] })) // fetched just now, but no language
    assert.equal(call('db:getAnime', movieId).original_language, null)
    api.clear(); let before = s.calls.length
    await syncLibrary(api, TODAY)
    assert.deepEqual(s.calls.slice(before).map(c => c.path), ['/movie/550'])
    assert.equal(call('db:getAnime', movieId).original_language, 'en')
    api.clear(); before = s.calls.length
    await syncLibrary(api, TODAY)
    assert.equal(s.calls.length, before) // known now: finished, left alone
  })
  await run('library sync stops quietly when the key is rejected', async () => {
    age(tvId); api.clear(); routes['/tv/1399'] = 401
    assert.deepEqual(await syncLibrary(api, TODAY), { synced: 0, notifications: [] })
    routes['/tv/1399'] = TV
  })

  // A second show: season 1 aired long ago but one of its episodes never got a date; season 2 is announced, undated.
  const HIATUS = { ...TV, id: 88, name: 'Long Break', last_episode_to_air: episode(1, 2, '2011-04-24'), next_episode_to_air: null }
  routes['/tv/88'] = HIATUS
  routes['/tv/88/season/1'] = { episodes: [episode(1, 1, '2011-04-17'), episode(1, 2, '2011-04-24'), episode(1, 3, null)] }
  routes['/tv/88/season/2'] = { episodes: [episode(2, 1, null), episode(2, 2, null), episode(2, 3, null)] }
  let hiatusId = 0
  await run('a cached season with an undated or not yet aired episode is asked for again, even when it is not the latest season', async () => {
    hiatusId = await saveTitle(api, 'tv', 88, TODAY)
    api.clear()
    const before = s.calls.length
    await saveTitle(api, 'tv', 88, TODAY)
    assert.deepEqual(s.calls.slice(before).map(c => c.path).sort(), ['/tv/88', '/tv/88/season/1', '/tv/88/season/2'])
    // …while a season whose episodes have all aired is not (the first show's season 1).
    api.clear(); const b2 = s.calls.length
    await saveTitle(api, 'tv', 1399, TODAY)
    assert.equal(s.calls.slice(b2).some(c => c.path === '/tv/1399/season/1'), false)
  })
  await run('Up Next with the window Home loads (400 days back, 120 ahead): a running show whose last episode is older than that offers nothing unaired', async () => {
    const now = Date.parse(airingAt(TODAY))
    call('db:upsertLibraryEntry', { anime_id: hiatusId, my_status: 'watching', progress: 2 })
    const row = call('db:getAnime', hiatusId)
    assert.deepEqual([row.airing_status, row.episodes_total], ['RELEASING', 6])
    const from = new Date(now - 400 * 86_400_000).toISOString(), to = new Date(now + 120 * 86_400_000).toISOString()
    assert.equal(call('db:getAiringSchedule', from, to).some((r: any) => r.anime_id === hiatusId), false) // its one row (2011) is outside the window
    // Up Next asks with `latest`: each title's last aired row comes along, however old.
    const rows = call('db:getAiringSchedule', from, to, true)
    assert.deepEqual(rows.filter((r: any) => r.anime_id === hiatusId).map((r: any) => r.episode), [2])
    const lib = call('db:getLibrary')
    const up = computeUpNext(lib, rows, now)
    assert.equal(up.ready.some(r => r.anime.id === hiatusId), false) // before: episode 3 of 6 "ready", none of 3–6 has aired
    assert.equal(up.waiting.some(w => w.anime.id === hiatusId), true)
    // The first show, same window: its latest aired row is inside it, so it is still offered.
    call('db:upsertLibraryEntry', { anime_id: tvId, my_status: 'watching', progress: 2 })
    assert.deepEqual(computeUpNext(call('db:getLibrary'), rows, now).ready.filter(r => r.anime.id === tvId).map(r => r.nextEp), [3])
    // Anime is unchanged: airing with no schedule rows still means "everything listed is out".
    const a = { id: 1, title: 'A', episodes_total: 12, airing_status: 'RELEASING', media_type: 'anime' } as any
    assert.equal(latestAired(a, [], now), 12)
    assert.equal(latestAired({ ...a, media_type: undefined }, [], now), 12)
    // No rows at all (not synced yet; a show on a break still has its last aired row, above): its known episodes count.
    assert.equal(latestAired({ ...a, media_type: 'tv' }, [], now), 12)
    assert.equal(latestAired({ ...a, media_type: 'tv', airing_status: 'FINISHED' }, [], now), 12)
  })
  await run('marking the last listed episode of a running movie / TV row does not complete it (Home, My List and the title page share the rule)', async () => {
    const running = { media_type: 'tv', airing_status: 'RELEASING', episodes_total: 6 }
    assert.equal(completionTotal(running), null)
    assert.equal(completionTotal({ ...running, airing_status: 'FINISHED' }), 6)
    assert.equal(completionTotal({ media_type: 'movie', airing_status: 'FINISHED', episodes_total: 1 }), 1)
    assert.equal(completionTotal({ media_type: 'anime', airing_status: 'RELEASING', episodes_total: 12 }), 12) // anime keeps its own behaviour
    assert.equal(completionTotal({ airing_status: 'RELEASING', episodes_total: 12 }), 12)
    // autoStatus (main process) keeps its own copy of the rule: the two agree on whether the last listed episode completes a title.
    for (const a of [running, { ...running, airing_status: 'FINISHED' }, { media_type: 'movie', airing_status: 'FINISHED', episodes_total: 1 }, { media_type: 'anime', airing_status: 'FINISHED', episodes_total: 12 }]) {
      const auto = autoStatus({ data: { progress: a.episodes_total }, current: { my_status: 'watching', progress: 0, started_at: '2026-01-01', finished_at: null }, episodesTotal: a.episodes_total, airingStatus: a.airing_status, today: TODAY })
      assert.equal(auto.my_status === 'completed', completionTotal(a) != null && a.episodes_total >= completionTotal(a)!, JSON.stringify(a))
    }
    const entry = { my_status: 'watching' as const, progress: 5, started_at: '2026-01-01', finished_at: null }
    const mark =(a: any) => progressAfterWatching({ entry, episode: 6, episodesTotal: completionTotal(a) })!
    assert.deepEqual([mark(running).progress, mark(running).my_status], [6, undefined])
    assert.equal(mark({ ...running, airing_status: 'FINISHED' }).my_status, 'completed')
  })
  await run('library sync stops at the first network failure instead of trying every title', async () => {
    age(tvId); age(hiatusId); api.clear()
    routes['/tv/1399'] = 500; routes['/tv/88'] = 500
    const before = s.calls.length
    assert.deepEqual(await syncLibrary(api, TODAY), { synced: 0, notifications: [] })
    assert.equal(s.calls.length, before + 1)
    routes['/tv/1399'] = TV; routes['/tv/88'] = HIATUS
  })
  await run('cached season data is checked again when it is read (it can come from an imported file)', async () => {
    call('db:setAppState', 'tmdb_tv_555', JSON.stringify({ at: 1, seasons: [
      { season: 1, episodes: [
        { episode: 1, name: 'ok', air: '2020-01-01', still: 'https://image.tmdb.org/t/p/w300/abc.jpg', runtime: 50 },
        { episode: 2, name: { html: '<img>' }, air: 'soon', still: 'https://evil.example/x.jpg', runtime: -1 },
        { episode: 3, name: 'x'.repeat(5000), air: null, still: 'https://image.tmdb.org/t/p/w300/../../x.jpg', runtime: null },
        { episode: 'four' }, null,
      ] },
      { season: 'two', episodes: [] }, { season: 3, episodes: 'none' }, null,
    ] }))
    const got = loadSeasons(555)
    assert.equal(got.length, 1)
    assert.deepEqual(got[0].episodes[0], { episode: 1, name: 'ok', air: '2020-01-01', still: 'https://image.tmdb.org/t/p/w300/abc.jpg', runtime: 50 })
    assert.deepEqual(got[0].episodes[1], { episode: 2, name: null, air: null, still: null, runtime: null })
    assert.deepEqual([got[0].episodes[2].name!.length, got[0].episodes[2].still], [300, null])
    assert.equal(got[0].episodes.length, 3)
    call('db:setAppState', 'tmdb_tv_555', 'not json'); assert.deepEqual(loadSeasons(555), [])
  })
}

main().catch(e => { failed++; console.log(`  ✕ tests crashed\n      ${e?.stack ?? e}`) }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

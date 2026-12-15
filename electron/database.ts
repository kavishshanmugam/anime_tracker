import type { IpcMain } from 'electron'
import { app, dialog } from 'electron'
import fs from 'fs'
import path from 'path'
import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js'
import zlib from 'node:zlib'
import { autoStatus } from './auto-status'
import { idsToFill, parseLocalTime, placeAddition, type IdFill } from './sync-merge'

let db: Database

const SCHEMA = `
CREATE TABLE IF NOT EXISTS anime (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mal_id INTEGER UNIQUE,
  anilist_id INTEGER UNIQUE,
  title TEXT NOT NULL,
  title_en TEXT,
  title_jp TEXT,
  cover_url TEXT,
  banner_url TEXT,
  cover_accent TEXT,
  episodes_total INTEGER,
  airing_status TEXT,
  season TEXT,
  season_year INTEGER,
  studio TEXT,
  genres TEXT,
  tags TEXT,
  synopsis TEXT,
  mean_score INTEGER,
  format TEXT,
  source TEXT,
  duration INTEGER,
  relations TEXT,
  external_links TEXT,
  updated_at TEXT DEFAULT (datetime('now')),
  media_type TEXT NOT NULL DEFAULT 'anime',
  tmdb_id INTEGER,
  tvdb_id INTEGER,
  tvdb_season INTEGER,
  original_language TEXT
);

CREATE TABLE IF NOT EXISTS library_entry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id INTEGER NOT NULL UNIQUE REFERENCES anime(id),
  my_status TEXT NOT NULL DEFAULT 'plan_to_watch',
  my_score INTEGER,
  progress INTEGER NOT NULL DEFAULT 0,
  rewatch_count INTEGER NOT NULL DEFAULT 0,
  started_at TEXT,
  finished_at TEXT,
  last_watched_at TEXT,
  notes TEXT,
  custom_tags TEXT,
  source TEXT NOT NULL DEFAULT 'manual',
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS airing_schedule (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id INTEGER NOT NULL REFERENCES anime(id),
  episode INTEGER NOT NULL,
  airing_at TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'scheduled',
  UNIQUE(anime_id, episode)
);

CREATE TABLE IF NOT EXISTS franchise_watch (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  root_anime_id INTEGER NOT NULL REFERENCES anime(id),
  related_anime_id INTEGER NOT NULL REFERENCES anime(id),
  relation_type TEXT NOT NULL,
  release_status TEXT,
  start_date TEXT,
  surfaced_at TEXT DEFAULT (datetime('now')),
  state TEXT NOT NULL DEFAULT 'watching',
  UNIQUE(root_anime_id, related_anime_id)
);

CREATE TABLE IF NOT EXISTS not_interested (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id INTEGER NOT NULL UNIQUE REFERENCES anime(id),
  reason TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS pending_review (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id INTEGER NOT NULL REFERENCES anime(id),
  detected_range TEXT,
  source_url_host TEXT,
  state TEXT NOT NULL DEFAULT 'pending',
  detected_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS watch_event (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id INTEGER NOT NULL REFERENCES anime(id),
  episode INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  watched_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_library_status ON library_entry(my_status);
CREATE INDEX IF NOT EXISTS idx_library_anime ON library_entry(anime_id);
CREATE INDEX IF NOT EXISTS idx_airing_date ON airing_schedule(airing_at);
CREATE INDEX IF NOT EXISTS idx_watch_event_anime ON watch_event(anime_id);
CREATE INDEX IF NOT EXISTS idx_anime_mal ON anime(mal_id);
CREATE INDEX IF NOT EXISTS idx_anime_anilist ON anime(anilist_id);
`

let dbPath: string
let SQL: SqlJsStatic

/**
 * Rename `from` over `to`. On Windows an antivirus or the search indexer holding the old file makes the rename fail
 * (EPERM / EBUSY / EACCES) for a moment: tried 5 times, 50–100 ms apart, then the error is thrown — the old file is
 * never copied over (a crash halfway would break it); the caller keeps the changes dirty and tries again later.
 */
export function replaceFile(from: string, to: string, rename: (from: string, to: string) => void = fs.renameSync): void {
  for (let i = 0; ; i++) {
    try { return rename(from, to) } catch (e: any) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e
      if (i === 4) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50 + 12 * i) // a short synchronous pause
    }
  }
}
// ponytail: a seam for the tests (a rename that keeps failing); nothing else sets it.
export const fileOps = { rename: fs.renameSync as (from: string, to: string) => void }

/** Write the whole database now: a temp file written and synced to the disk, then renamed over the old one (a crash leaves one or the other, never half). */
function writeNow(): void {
  const data = db.export()
  const tmpPath = dbPath + '.tmp'
  try {
    const fd = fs.openSync(tmpPath, 'w')
    try { fs.writeSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    replaceFile(tmpPath, dbPath, fileOps.rename)
  } catch (e) {
    try { fs.unlinkSync(tmpPath) } catch { /* cleanup best-effort */ }
    throw e
  }
}

// Writes are coalesced: a change marks the database dirty and the file is written about a second later (one write
// for a burst of changes). flushSave() writes at once: on quit, before a backup or an export, before another file is opened.
let dirty = false, timer: ReturnType<typeof setTimeout> | null = null
function save(): void {
  dirty = true
  if (timer) return
  timer = setTimeout(() => {
    timer = null
    // A failed write (disk full, file locked by a virus scanner) keeps the changes in memory, marked dirty: tried again.
    try { flushSave() } catch (e) { console.warn('[db] save failed, retrying:', e); save() }
  }, 1000)
  timer.unref?.()
}
/** Changes not yet in the file. */
export const isDirty = () => dirty
/** Write pending changes now. Throws when the file cannot be written (the changes stay in memory, still dirty). */
export function flushSave(): void {
  if (timer) { clearTimeout(timer); timer = null }
  if (!dirty || !db) return
  writeNow()
  dirty = false
}

const DAY = 86_400_000
const HEADER = Buffer.from('SQLite format 3\0', 'latin1')
/** A database file that SQLite can use — its header, it opens, its quick check passes — opened; else null. */
function openUsable(buf: Buffer): Database | null {
  if (buf.length < 100 || !buf.subarray(0, 16).equals(HEADER)) return null
  let d: Database | null = null
  try { d = new SQL.Database(buf); if (d.exec('PRAGMA quick_check')[0]?.values[0]?.[0] === 'ok') return d } catch { /* not usable */ }
  d?.close()
  return null
}
const usable = (buf: Buffer): boolean => { const d = openUsable(buf); d?.close(); return !!d }
const backupDir = () => path.join(path.dirname(dbPath), 'backups')
/** The backups, newest first (senpai-<ISO time>.db sorts by time). */
const backups = (): string[] => { try { return fs.readdirSync(backupDir()).filter(f => /^senpai-.*\.db$/.test(f)).sort().reverse() } catch { return [] } }

/**
 * Copy the database file to backups/ — only a usable file, and only when it differs from the newest backup. Kept: the
 * last 5, plus the newest of each of the last 7 days (so a bad day cannot push every good copy out).
 */
export function backupDatabase(now = Date.now()): void {
  if (!dbPath) return
  if (db) flushSave()
  if (!fs.existsSync(dbPath)) return
  const buf = fs.readFileSync(dbPath)
  if (!usable(buf)) { console.warn('[db] not backed up: the database file is not a usable SQLite file'); return }
  const dir = backupDir(), list = backups()
  if (list[0] && fs.readFileSync(path.join(dir, list[0])).equals(buf)) return
  fs.mkdirSync(dir, { recursive: true })
  const name = `senpai-${new Date(now).toISOString().replace(/[:.]/g, '-')}.db`
  fs.writeFileSync(path.join(dir, name), buf)
  const all = [name, ...list.filter(f => f !== name)], keep = new Set(all.slice(0, 5)), days = new Set<string>()
  const since = new Date(now - 7 * DAY).toISOString().slice(0, 10)
  for (const f of all) { const d = f.slice(7, 17); if (d >= since && !days.has(d)) { days.add(d); keep.add(f) } }
  for (const f of all) if (!keep.has(f)) { try { fs.unlinkSync(path.join(dir, f)) } catch { /* next time */ } }
}

/** Set when the database file was unusable at start and was replaced: what to tell the user (main.ts shows it). */
export let recoveryNote: string | null = null

export async function initDatabase(wasmPath: string, file: string): Promise<void> {
  if (db && dbPath) flushSave() // another file was open (tests reopen): its changes first
  dbPath = file
  recoveryNote = null
  SQL ??= await initSqlJs({
    locateFile: () => wasmPath,
  })

  if (fs.existsSync(dbPath)) {
    const opened = openUsable(fs.readFileSync(dbPath))
    if (opened) {
      db = opened
      // ponytail: the backup reads and checks the file once more (a second parse at start); fine at library sizes.
      try { backupDatabase() } catch (e) { console.error('[db] backup failed:', e) }
    } else {
      // An empty or damaged file must never open as an empty library (the next save would make that permanent): it
      // is moved aside, and the newest usable backup is opened instead.
      const aside = `${dbPath}.broken-${Date.now()}`
      fs.renameSync(dbPath, aside)
      const good = backups().map(f => path.join(backupDir(), f)).find(f => { try { return usable(fs.readFileSync(f)) } catch { return false } })
      db = good ? new SQL.Database(fs.readFileSync(good)) : new SQL.Database()
      recoveryNote = `The library file could not be read, so it was moved aside (${path.basename(aside)}). ` +
        (good ? `Your library was restored from the backup ${path.basename(good)}; changes made after that backup are missing.` : 'No usable backup was found, so Home Media starts with an empty library.')
      console.warn(`[db] ${recoveryNote}`)
    }
  } else {
    db = new SQL.Database()
  }

  db.run(SCHEMA)
  migrate()
  pruneCaches()
  save()
}

/**
 * Old cache entries in app_state (the renderer's AniList / Jikan caches, `{ at, … }`): dropped at start once well past
 * their expiry (a month; they live 1 h – 7 days), so the table does not grow with every title ever opened. Prefixes of
 * older versions that nothing reads any more go whatever their age.
 */
const CACHES = ['recs_src_', 'episodes3_', 'episode_flags1_', 'franchise_'], OLD_CACHES = ['episodes2_']
function pruneCaches(now = Date.now()): void {
  const all = [...CACHES, ...OLD_CACHES]
  for (const { key, value } of query(`SELECT key, value FROM app_state WHERE ${all.map(() => 'key GLOB ?').join(' OR ')}`, all.map(p => `${p}*`))) {
    if (OLD_CACHES.some(p => key.startsWith(p))) { db.run('DELETE FROM app_state WHERE key = ?', [key]); continue }
    if (!CACHES.some(p => key.startsWith(p))) continue
    let at = NaN
    try { at = Number(JSON.parse(value)?.at) } catch { /* unreadable: dropped */ }
    if (!(at > now - 30 * DAY)) db.run('DELETE FROM app_state WHERE key = ?', [key])
  }
}

export const MEDIA_TYPES = ['anime', 'tv', 'movie'] as const
/** app_state keys holding sign-in tokens / API keys, encrypted for this machine: never exported, never imported. */
export const SERVER_STATE = 'home_server'
/** This install's id towards Jellyfin (home-server.ts deviceId). Not secret, but it must not travel in a backup: a restore on another PC would clone it. */
export const DEVICE_STATE = 'device_id'
/**
 * Removing watched titles from the home server by itself (electron/server-space.ts): the settings and the log of what
 * was removed. Only the main process writes them — not a backup file and not the renderer's general settings channel,
 * so nothing but the switch in Settings can turn deleting on.
 */
export const CLEAN_STATE = 'server_clean'
export const CLEAN_LOG_STATE = 'server_clean_log'
/** When the automatic clean-up last ran (ms), so that it runs at most once a day across restarts. */
export const CLEAN_RAN_STATE = 'server_clean_ran'
/** The sources' state: the Safe Browsing key and the approved domains (electron/sources/engine.ts). Machine-local too. */
const STREAM_STATE = 'stream_state'
const SECRET_STATE = ['accounts', 'tmdb', STREAM_STATE, SERVER_STATE, DEVICE_STATE, CLEAN_STATE, CLEAN_LOG_STATE, CLEAN_RAN_STATE]
/** Keys the renderer can neither read nor write through db:getAppState / db:setAppState. */
const MAIN_ONLY_STATE = [SERVER_STATE, DEVICE_STATE, CLEAN_STATE, CLEAN_LOG_STATE, CLEAN_RAN_STATE]
/** Keys the renderer may read (as before) but never write: sign-in tokens, the TMDB key, the sources' state — each has its own main-process handler. */
const NO_RENDERER_WRITE = ['accounts', 'tmdb', STREAM_STATE]
/**
 * A settings key that may come from outside the main process (the renderer, a backup file): a plain, non-empty string
 * without control characters. SQLite gets a bound string as a C string, so "home_server\0" would pass a === check
 * here and still read or replace the home_server row.
 */
export const stateKeyOk = (key: unknown): key is string => typeof key === 'string' && key.length > 0 && key.length <= 200 && !/[\u0000-\u001f\u007f]/.test(key)

/**
 * Additive changes for databases made before a column existed (CREATE TABLE IF NOT EXISTS leaves an old table as it is).
 * Movies and TV shows live in the `anime` table: media_type says which, tmdb_id is their TMDB id. Every row from before
 * is anime (the column default).
 */
function migrate(): void {
  const cols = new Set(query('PRAGMA table_info(anime)').map((r: any) => r.name))
  if (!cols.has('media_type')) db.run("ALTER TABLE anime ADD COLUMN media_type TEXT NOT NULL DEFAULT 'anime'")
  if (!cols.has('tmdb_id')) db.run('ALTER TABLE anime ADD COLUMN tmdb_id INTEGER')
  // TheTVDB series id (what Sonarr knows a show by): filled in for TV and anime rows once a home server is set up. Not unique:
  // AniList lists each season of an anime as its own entry, TVDB has one series for all of them.
  if (!cols.has('tvdb_id')) db.run('ALTER TABLE anime ADD COLUMN tvdb_id INTEGER')
  if (!cols.has('tvdb_season')) db.run('ALTER TABLE anime ADD COLUMN tvdb_season INTEGER')
  // TMDB's original language of a movie / TV show ('ta' = Tamil): which root folder a request goes to, which audio plays first.
  if (!cols.has('original_language')) db.run('ALTER TABLE anime ADD COLUMN original_language TEXT')
  // A TMDB movie and a TMDB show can share a number, so the id is unique per type.
  db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_anime_tmdb ON anime(media_type, tmdb_id) WHERE tmdb_id IS NOT NULL')
}

// Helper: run SELECT, return array of row objects
function query(sql: string, params: any[] = []): any[] {
  const stmt = db.prepare(sql)
  stmt.bind(params)
  const rows: any[] = []
  while (stmt.step()) {
    rows.push(stmt.getAsObject())
  }
  stmt.free()
  return rows
}

// Helper: run INSERT/UPDATE/DELETE, save, return changes info
/** Set while a batch runs: the file is written once at the end instead of after every statement. */
let deferSave = false
function run(sql: string, params: any[] = []): { lastId: number } {
  db.run(sql, params)
  const lastId = (query('SELECT last_insert_rowid() as id')[0] as any).id
  if (!deferSave) save()
  return { lastId }
}

// --- Anime columns for building upsert ---
const ANIME_COLS = [
  'mal_id', 'anilist_id', 'title', 'title_en', 'title_jp',
  'cover_url', 'banner_url', 'cover_accent', 'episodes_total',
  'airing_status', 'season', 'season_year', 'studio', 'genres',
  'tags', 'synopsis', 'mean_score', 'format', 'source', 'duration',
  'relations', 'external_links', 'media_type', 'tmdb_id', 'original_language',
] as const

/**
 * Insert or update a show (the body of db:upsertAnime, exported so the TMDB module writes rows the same way). Returns the row id.
 * Anime is found by MAL / AniList id; a movie or TV show only by (media_type, tmdb_id). The two never mix: a TMDB row
 * never gets a MAL / AniList id, an anime row never gets a TMDB id, and a row's type and TMDB id never change.
 */
export function upsertAnimeRow(input: any): number {
  let data = input
  const type = data.media_type ?? 'anime'
  if (!MEDIA_TYPES.includes(type)) throw new Error('upsertAnime: unknown media_type')
  let existingId: number | null = null
  if (type === 'anime') {
    data = { ...data, tmdb_id: undefined }
    // Dedup: check by mal_id or anilist_id first to get existing id
    if (data.mal_id) {
      const row = query('SELECT id FROM anime WHERE mal_id = ?', [data.mal_id])
      if (row.length) existingId = row[0].id
    }
    if (!existingId && data.anilist_id) {
      const row = query('SELECT id FROM anime WHERE anilist_id = ?', [data.anilist_id])
      if (row.length) existingId = row[0].id
    }
  } else {
    if (!Number.isInteger(data.tmdb_id) || data.tmdb_id <= 0) throw new Error('upsertAnime: a movie / TV show needs a TMDB id')
    data = { ...data, mal_id: undefined, anilist_id: undefined }
    existingId = query('SELECT id FROM anime WHERE media_type = ? AND tmdb_id = ?', [type, data.tmdb_id])[0]?.id ?? null
  }

  if (existingId) {
    // A service id that another show already has is left out (the rest is still written): one AniList / MAL entry, one row.
    const owned = (c: string) => (c === 'mal_id' || c === 'anilist_id') && data[c] != null
      && query(`SELECT id FROM anime WHERE ${c} = ? AND id != ?`, [data[c], existingId]).length > 0
    const cols = ANIME_COLS.filter(c => data[c] !== undefined && c !== 'media_type' && c !== 'tmdb_id' && !owned(c))
    const sets = cols.map(c => `${c} = ?`)
    sets.push("updated_at = datetime('now')")
    run(`UPDATE anime SET ${sets.join(', ')} WHERE id = ?`, [...cols.map(c => data[c]), existingId])
    return existingId
  }
  const cols = ANIME_COLS.filter(c => data[c] !== undefined)
  // title is required
  if (!cols.includes('title')) throw new Error('title is required for new anime')
  return run(`INSERT INTO anime (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map(c => data[c])).lastId
}

/** One airing-schedule row (the body of db:upsertAiringSchedule). */
export function upsertAiring(data: { anime_id: number; episode: number; airing_at: string; state?: string }): number {
  return run(`
    INSERT INTO airing_schedule (anime_id, episode, airing_at, state)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(anime_id, episode) DO UPDATE SET
      airing_at = excluded.airing_at,
      state = excluded.state
  `, [data.anime_id, data.episode, data.airing_at, data.state ?? 'scheduled']).lastId
}

/** Replace a title's whole airing schedule: rows for episodes that no longer exist (removed / cancelled at the source) go away too. */
export function replaceAiring(animeId: number, rows: { episode: number; airing_at: string }[]): void {
  batch(() => {
    run('DELETE FROM airing_schedule WHERE anime_id = ?', [animeId])
    for (const r of rows) upsertAiring({ anime_id: animeId, ...r })
  })
}

/** Run several writes with one file write at the end (they stay applied in memory if one of them throws). */
export function batch<T>(fn: () => T): T {
  if (deferSave) return fn()
  deferSave = true
  try { return fn() } finally { deferSave = false; save() }
}

// ponytail: direct accessors for use by other main-process modules (stream-resolver)
// Library-entry change listeners (AniList / MAL sync).
const entryListeners = new Set<(animeId: number) => void>()
export function onEntryChanged(fn: (animeId: number) => void) { entryListeners.add(fn) }
function notifyEntryChanged(animeId: number) { for (const fn of entryListeners) { try { fn(animeId) } catch { /* */ } } }

/** Read helpers for main-process modules. */
export function getAnimeRow(id: number): any | null { return query('SELECT * FROM anime WHERE id = ?', [id])[0] ?? null }
export function getEntryRow(animeId: number): any | null { return query('SELECT * FROM library_entry WHERE anime_id = ?', [animeId])[0] ?? null }
/** Library shows AniList / MAL sync may send: anime only, never a movie or TV row. */
export function getAllEntryAnimeIds(): number[] { return query("SELECT le.anime_id FROM library_entry le JOIN anime a ON a.id = le.anime_id WHERE a.media_type = 'anime'").map((r: any) => r.anime_id) }
/** Library rows that came from TMDB (movies and TV shows), with their entry status. */
export function getTmdbLibrary(): any[] { return query("SELECT a.*, le.my_status, le.progress FROM library_entry le JOIN anime a ON a.id = le.anime_id WHERE a.media_type != 'anime' AND a.tmdb_id IS NOT NULL") }
/** Record a row's TheTVDB id. `updated_at` is left alone (it says when the title's details were last fetched). */
/** `season`: the TVDB season an anime entry is (-1 = not one single season); null for a TV show. */
export function setTvdbId(id: number, tvdbId: number, season: number | null = null): void { run('UPDATE anime SET tvdb_id = ?, tvdb_season = ? WHERE id = ?', [tvdbId, season, id]) }
/** What the home server batch needs of many rows, in a few queries instead of one per row. */
export function getServerRows(ids: number[]): any[] {
  const out: any[] = []
  for (let i = 0; i < ids.length; i += 500) {
    const part = ids.slice(i, i + 500)
    out.push(...query(`SELECT id, media_type, format, tmdb_id, anilist_id, tvdb_id, tvdb_season FROM anime WHERE id IN (${part.map(() => '?').join()})`, part))
  }
  return out
}
/**
 * What the auto-clean rule reads: EVERY library entry (the rule itself keeps to Watching / Completed; the others are
 * needed to see which entries share a season of the server's series), with its progress, and every watch event.
 */
export function getCleanRows(): any[] {
  return query(`SELECT a.id, a.title, a.title_en, a.media_type, a.format, a.tmdb_id, a.tvdb_id, a.tvdb_season, a.airing_status, a.episodes_total,
    le.my_status, le.my_score, le.progress, le.rewatch_count, le.started_at
    FROM library_entry le JOIN anime a ON a.id = le.anime_id`)
}
/**
 * The titles of the OTHER library entries that are the same TheTVDB series (the other seasons of an anime, as the
 * list has them); with `season`, only those saved as that same season of it (entries that share one season).
 */
export function getSeriesMates(tvdbId: number, exceptId: number, season?: number): string[] {
  return query(`SELECT a.title FROM library_entry le JOIN anime a ON a.id = le.anime_id WHERE a.tvdb_id = ? AND a.id != ?${season === undefined ? '' : ' AND a.tvdb_season = ?'} ORDER BY a.id LIMIT 50`,
    season === undefined ? [tvdbId, exceptId] : [tvdbId, exceptId, season]).map((r: any) => String(r.title))
}
export function getWatchEvents():{ anime_id: number; episode: number; watched_at: string | null }[] { return query('SELECT anime_id, episode, watched_at FROM watch_event') }
export function findTmdbRow(type: string, tmdbId: number): any | null { return query('SELECT * FROM anime WHERE media_type = ? AND tmdb_id = ?', [type, tmdbId])[0] ?? null }
/** The row a TheTVDB series is (a TV show, or the anime entry that is `season` of it); rows in the library first. */
export function findTvdbRow(tvdbId: number, season: number | null = null): any | null {
  return query(`SELECT a.* FROM anime a LEFT JOIN library_entry le ON le.anime_id = a.id WHERE a.tvdb_id = ?
    ORDER BY (a.media_type = 'tv' OR a.tvdb_season = ?) DESC, le.id IS NULL, a.id LIMIT 1`, [tvdbId, season ?? -2])[0] ?? null
}

/** Default minutes per episode when a row has no runtime: a movie, a TV episode, an anime episode. */
const MINUTES = "COALESCE(a.duration, CASE a.media_type WHEN 'movie' THEN 110 WHEN 'tv' THEN 45 ELSE 24 END)"

export function getAppState(key: string): string | null {
  const rows = query('SELECT value FROM app_state WHERE key = ?', [key])
  return rows[0]?.value ?? null
}

export function setAppState(key: string, value: string): void {
  run('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)', [key, value])
}

/** Today as the user's local 'YYYY-MM-DD' (start / finish dates; same as dayKey() in src/lib/stats.ts, which main cannot import). */
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/**
 * The one way a library entry is written (moved out of registerAllHandlers unchanged so sync can use it).
 * fromSync = the values came from AniList / MyAnimeList: write them exactly as given — status does not follow progress,
 * no start / finish date is invented, and the change is not pushed back to the sites. stamp = the `updated_at` to record
 * instead of "now" (the site's own change time, 'YYYY-MM-DD HH:MM:SS' UTC), so a pulled value does not look freshly edited.
 */
function upsertEntry(data: any, fromSync = false, stamp: string | null = null): number {
  const at = stamp ? '?' : "datetime('now')", atVal = stamp ? [stamp] : []
  // Existing entry: update ONLY the fields provided (partial updates must never reset
  // status/progress/rewatch count to defaults). New entry: insert with defaults.
  const ENTRY_COLS = ['my_status', 'my_score', 'progress', 'rewatch_count', 'started_at', 'finished_at',
    'last_watched_at', 'notes', 'custom_tags', 'source'] as const
  const existing = query('SELECT id, my_status, progress, started_at, finished_at FROM library_entry WHERE anime_id = ?', [data.anime_id])
  // Status follows progress (start → Watching, last episode → Completed) unless the caller picked a status.
  const show = query('SELECT episodes_total, airing_status FROM anime WHERE id = ?', [data.anime_id])[0]
  if (!fromSync) data = { ...data, ...autoStatus({ data, current: existing[0] ?? null, episodesTotal: show?.episodes_total, airingStatus: show?.airing_status, today: localDay() }) }
  if (existing.length) {
    const cols = ENTRY_COLS.filter(c => data[c] !== undefined)
    if (cols.length) {
      run(`UPDATE library_entry SET ${cols.map(c => `${c} = ?`).join(', ')}, updated_at = ${at} WHERE anime_id = ?`,
        [...cols.map(c => data[c]), ...atVal, data.anime_id])
    }
    if (!fromSync) notifyEntryChanged(data.anime_id)
    return existing[0].id
  }
  const { lastId } = run(`
    INSERT INTO library_entry (anime_id, my_status, my_score, progress, rewatch_count, started_at, finished_at, last_watched_at, notes, custom_tags, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${at})
  `, [
    data.anime_id,
    data.my_status ?? 'plan_to_watch',
    data.my_score ?? null,
    data.progress ?? 0,
    data.rewatch_count ?? 0,
    data.started_at ?? null,
    data.finished_at ?? null,
    data.last_watched_at ?? null,
    data.notes ?? null,
    data.custom_tags ?? null,
    data.source ?? 'manual',
    ...atVal,
  ])
  if (!fromSync) notifyEntryChanged(data.anime_id)
  return lastId
}

/** Library rows with the ids sync matches on (see sync-merge.ts LocalEntry). */
export function getSyncEntries(): any[] {
  return query(`SELECT le.anime_id, a.title, a.anilist_id, a.mal_id, le.my_status, le.progress, le.my_score,
    le.started_at, le.finished_at, le.rewatch_count, le.updated_at FROM library_entry le JOIN anime a ON a.id = le.anime_id
    WHERE a.media_type = 'anime'`) // movies and TV shows are not on AniList / MAL: never compared, never sent
}

/** The anime rows (ids) that already have this MAL id / this AniList id. */
export function findAnimeIds(malId: number | null, anilistId: number | null): { byMal: number | null; byAniList: number | null } {
  return {
    byMal: (malId && query('SELECT id FROM anime WHERE mal_id = ?', [malId])[0]?.id) || null,
    byAniList: (anilistId && query('SELECT id FROM anime WHERE anilist_id = ?', [anilistId])[0]?.id) || null,
  }
}

/**
 * Write what a sync pull decided: patches for shows already in the list, plus shows that were only on the site
 * (a bare anime row — ids + title — unless the show is already known; the usual enrichment fills in the rest).
 * Values are written as given (upsertEntry fromSync); the database file is written once at the end.
 * failedUpdates = shows whose patch was not written. saveError = everything is applied in memory but the file could not be
 * written (the next successful write of anything saves it too).
 */
export function applySync(
  updates: { anime_id: number; patch: Record<string, string | number | null>; stamp?: string | null }[],
  additions: { anilist_id: number | null; mal_id: number | null; title: string; entry: Record<string, string | number | null>; stamp?: string | null }[],
  links: ({ anime_id: number } & IdFill)[] = [],
): { updated: number; added: number; linked: number; failed: number; failedUpdates: number[]; saveError?: string } {
  let updated = 0, added = 0, linked = 0, failed = 0, saveError: string | undefined
  const failedUpdates: number[] = []
  const stampOf = (s?: string | null) => s && parseLocalTime(s) !== null ? s : null // anything else → "now"
  // Record a service id on a show: only into an empty column, and only when no other show has that id (idsToFill).
  const fillIds = (animeId: number, ids: { anilist_id?: number | null; mal_id?: number | null }): boolean => {
    const row = getAnimeRow(animeId)
    const fill = row ? idsToFill(row, ids, (col, id) => query(`SELECT id FROM anime WHERE ${col} = ?`, [id])[0]?.id) : {}
    for (const [col, id] of Object.entries(fill)) run(`UPDATE anime SET ${col} = ? WHERE id = ? AND ${col} IS NULL`, [id, animeId])
    return Object.keys(fill).length > 0
  }
  deferSave = true
  try {
    for (const l of links) {
      try { if (fillIds(l.anime_id, l)) linked++ } catch { failed++ }
    }
    for (const u of updates) {
      try {
        if (!getEntryRow(u.anime_id)) throw new Error('not in the list') // removed since the preview: never re-created by a patch
        upsertEntry({ ...u.patch, anime_id: u.anime_id }, true, stampOf(u.stamp))
        updated++
      } catch { failed++; failedUpdates.push(u.anime_id) }
    }
    for (const a of additions) {
      try {
        const owners = findAnimeIds(a.mal_id, a.anilist_id)
        const place = placeAddition(owners.byMal, owners.byAniList)
        if (place.action === 'reject') throw new Error('ids point at two different shows') // accounts.ts filters these out with a note first
        const animeId: number = place.action === 'reuse' ? place.id
          : run('INSERT INTO anime (mal_id, anilist_id, title) VALUES (?, ?, ?)', [a.mal_id, a.anilist_id, a.title]).lastId
        if (getEntryRow(animeId)) throw new Error('already in the list') // never overwrite an entry through the "new show" path
        if (place.action === 'reuse') fillIds(animeId, a) // a show already known by one id learns the other
        upsertEntry({ ...a.entry, anime_id: animeId }, true, stampOf(a.stamp))
        added++
      } catch { failed++ }
    }
  } finally {
    deferSave = false
    try { save(); flushSave() } catch (e: any) { saveError = String(e?.message ?? e) }
  }
  return { updated, added, linked, failed, failedUpdates, ...(saveError ? { saveError } : {}) }
}

const IMPORT_TABLES = ['anime', 'library_entry', 'airing_schedule', 'franchise_watch', 'not_interested', 'pending_review', 'watch_event', 'app_state']
/** Child tables with a natural key: a row of the file replaces the local row with that key. The others are only added when no identical row is there (a backup imported twice does not double the watch history). */
const KEYED = ['library_entry', 'airing_schedule', 'franchise_watch', 'not_interested', 'app_state']
const ANIME_REFS = ['anime_id', 'root_anime_id', 'related_anime_id']

/**
 * Import a JSON backup (db:exportData's format) into this library. A backup of the file is taken first. Each title of
 * the file is matched to the local row that is the same title (MAL id, AniList id, or TMDB type + id) and updated,
 * else added with a new id; the rows of the other tables get new ids and follow their title to its local id — the ids
 * in the file never overwrite unrelated local rows. Rows that cannot be written are skipped (counted in `skipped`).
 */
export function importBackup(json: string): { imported: number; skipped?: number; error?: string } {
  let data: any
  try { data = JSON.parse(json) } catch { return { imported: 0, error: 'That file is not a Home Media backup (not JSON)' } }
  if (!data || typeof data !== 'object' || Array.isArray(data) || !IMPORT_TABLES.some(t => Array.isArray(data[t]))) return { imported: 0, error: 'That file is not a Home Media backup' }
  try { backupDatabase() } catch (e: any) { return { imported: 0, error: `Could not back up your library first, so nothing was imported (${e?.message ?? e})` } }

  // ponytail: whitelist valid column names per table to prevent SQL injection via crafted keys
  const columns: Record<string, Set<string>> = {}
  for (const t of IMPORT_TABLES) columns[t] = new Set(query(`PRAGMA table_info(${t})`).map((r: any) => r.name))
  /** File title id → local id. */
  const idMap = new Map<unknown, number>()
  const localOf = (r: any): number | null => {
    for (const c of ['mal_id', 'anilist_id'] as const) if (r[c] != null) { const id = query(`SELECT id FROM anime WHERE ${c} = ?`, [r[c]])[0]?.id; if (id) return id }
    const type = MEDIA_TYPES.includes(r.media_type) ? r.media_type : 'anime'
    return r.tmdb_id != null ? query('SELECT id FROM anime WHERE media_type = ? AND tmdb_id = ?', [type, r.tmdb_id])[0]?.id ?? null : null
  }
  // A partial backup (only watch events, say) names titles by this library's own ids: those are taken as they are when
  // the file has no title with that id and the title is here. A title the file does have follows idMap.
  const fileIds = new Set((Array.isArray(data.anime) ? data.anime : []).map((r: any) => r?.id))
  const refOf = (v: unknown): number | undefined => idMap.get(v)
    ?? (!fileIds.has(v) && Number.isInteger(v) && query('SELECT 1 FROM anime WHERE id = ?', [v as number]).length ? v as number : undefined)
  let count = 0, skipped = 0
  db.run('BEGIN TRANSACTION')
  try {
    for (const table of IMPORT_TABLES) {
      const rows = Array.isArray(data[table]) ? data[table] : []
      for (const row of rows) {
        if (!row || typeof row !== 'object') { skipped++; continue }
        try {
          // Sign-in tokens, keys and the sources' state are machine-local: importing them would silently break them.
          if (table === 'app_state' && (!stateKeyOk(row.key) || SECRET_STATE.includes(row.key))) { skipped++; continue }
          const cols = Object.keys(row).filter(c => columns[table].has(c) && c !== 'id')
          const vals = cols.map(c => table === 'anime' ? (c === 'media_type' && !MEDIA_TYPES.includes(row[c]) ? 'anime' : row[c])
            : ANIME_REFS.includes(c) ? refOf(row[c]) : row[c])
          // A child row whose title is not in the file (or was skipped): nothing to attach it to.
          if (table !== 'anime' && cols.some((c, i) => ANIME_REFS.includes(c) && vals[i] === undefined)) { skipped++; continue }
          if (table === 'anime') {
            const local = localOf(row)
            if (local) {
              // The same title: its details are updated; which title it is (ids, type) stays as it is here.
              const set = cols.filter(c => !['mal_id', 'anilist_id', 'tmdb_id', 'media_type'].includes(c))
              if (set.length) db.run(`UPDATE anime SET ${set.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, [...set.map(c => vals[cols.indexOf(c)]), local])
              idMap.set(row.id, local)
            } else {
              db.run(`INSERT INTO anime (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals)
              idMap.set(row.id, (query('SELECT last_insert_rowid() AS id')[0] as any).id)
            }
          } else if (KEYED.includes(table)) {
            db.run(`INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals)
          } else {
            if (query(`SELECT 1 FROM ${table} WHERE ${cols.map(c => `${c} IS ?`).join(' AND ')} LIMIT 1`, vals).length) { skipped++; continue }
            db.run(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, vals)
          }
          count++
        } catch { skipped++ }
      }
    }
    db.run('COMMIT')
  } catch (e) {
    db.run('ROLLBACK')
    throw e
  }
  // A backup file brings watch history and progress with it, and the automatic clean-up of the home server decides
  // by those: it stays away for a day after an import (its "last run" is now), so there is time to look at the preview.
  if (count) db.run('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)', [CLEAN_RAN_STATE, String(Date.now())])
  save()
  return { imported: count, ...(skipped ? { skipped } : {}), ...(!count ? { error: 'Nothing in that file could be imported' } : {}) }
}

export function registerAllHandlers(ipcMain: IpcMain): void {
  // ---- DB handlers ----

  ipcMain.handle('db:getAllAnime', () => {
    return query('SELECT * FROM anime ORDER BY title')
  })

  ipcMain.handle('db:getAnime', (_e, id: number) => {
    const rows = query('SELECT * FROM anime WHERE id = ?', [id])
    return rows[0] ?? null
  })

  ipcMain.handle('db:getAnimeByMalId', (_e, malId: number) => {
    const rows = query('SELECT * FROM anime WHERE mal_id = ?', [malId])
    return rows[0] ?? null
  })

  ipcMain.handle('db:getAnimeByAnilistId', (_e, anilistId: number) => {
    const rows = query('SELECT * FROM anime WHERE anilist_id = ?', [anilistId])
    return rows[0] ?? null
  })

  ipcMain.handle('db:upsertAnime', (_e, data: any) => upsertAnimeRow(data))

  ipcMain.handle('db:getLibrary', () => {
    const rows = query(`
      SELECT a.*,
        le.id as entry_id, le.anime_id, le.my_status, le.my_score, le.progress,
        le.rewatch_count, le.started_at, le.finished_at, le.last_watched_at,
        le.notes, le.custom_tags, le.source as entry_source, le.updated_at as entry_updated_at
      FROM library_entry le
      JOIN anime a ON a.id = le.anime_id
      ORDER BY le.updated_at DESC
    `)
    return rows.map(r => ({
      ...r,
      entry: {
        id: r.entry_id, anime_id: r.anime_id, my_status: r.my_status,
        my_score: r.my_score, progress: r.progress, rewatch_count: r.rewatch_count,
        started_at: r.started_at, finished_at: r.finished_at,
        last_watched_at: r.last_watched_at, notes: r.notes,
        custom_tags: r.custom_tags, source: r.entry_source, updated_at: r.entry_updated_at,
      },
    }))
  })

  ipcMain.handle('db:getLibraryEntry', (_e, animeId: number) => {
    const rows = query(`
      SELECT * FROM library_entry WHERE anime_id = ?
    `, [animeId])
    return rows[0] ?? null
  })

  ipcMain.handle('db:upsertLibraryEntry', (_e, data: any) => upsertEntry(data))

  ipcMain.handle('db:deleteLibraryEntry', (_e, animeId: number) => {
    run('DELETE FROM library_entry WHERE anime_id = ?', [animeId])
    return true
  })

  // Many entries in one go (bulk edit, tag rename / delete): the same per-entry logic as the two handlers above
  // (status follows progress, sync is told about each entry), but the database file is written once at the end.
  // Each change is { anime_id, patch } — patch = fields to write, or null to remove the entry. Only entries already
  // in the list are touched.
  ipcMain.handle('db:bulkLibrary', (_e, ops: unknown) => {
    // ponytail: 5000 is far above any real list; raise it if someone gets there.
    if (!Array.isArray(ops) || ops.length > 5000) throw new Error('bulkLibrary: expected a list of at most 5000 changes')
    let done = 0, failed = 0
    deferSave = true
    try {
      for (const op of ops) {
        try {
          const id = op?.anime_id
          if (!Number.isInteger(id) || id <= 0 || !getEntryRow(id)) throw new Error('not in the list')
          if (op.patch === null) run('DELETE FROM library_entry WHERE anime_id = ?', [id])
          else if (typeof op.patch === 'object' && !Array.isArray(op.patch)
            && Object.values(op.patch).every(v => v === null || typeof v === 'string' || typeof v === 'number')) upsertEntry({ ...op.patch, anime_id: id })
          else throw new Error('bad patch')
          done++
        } catch { failed++ }
      }
    } finally {
      deferSave = false
      save()
    }
    return { done, failed }
  })

  // `latest`: also each title's last row before `from` (its latest aired episode, however old), so Up Next can tell a
  // show on a long break (last episode older than the window: nothing new) from one with no schedule data at all.
  ipcMain.handle('db:getAiringSchedule', (_e, from: string, to: string, latest?: boolean) => {
    const rows = query(`
      SELECT s.id as schedule_id, s.anime_id, s.episode, s.airing_at, s.state,
        a.id as a_id, a.title, a.title_en, a.cover_url, a.cover_accent, a.episodes_total, a.anilist_id, a.mal_id, a.airing_status, a.media_type
      FROM airing_schedule s
      JOIN anime a ON a.id = s.anime_id
      WHERE s.airing_at BETWEEN ? AND ?
        OR (? = 1 AND s.airing_at = (SELECT MAX(p.airing_at) FROM airing_schedule p WHERE p.anime_id = s.anime_id AND p.airing_at < ?))
      ORDER BY s.airing_at ASC
    `, [from, to, latest === true ? 1 : 0, from])
    return rows.map(r => ({
      id: r.schedule_id, anime_id: r.anime_id, episode: r.episode,
      airing_at: r.airing_at, state: r.state,
      anime: { id: r.a_id, title: r.title, title_en: r.title_en, cover_url: r.cover_url, cover_accent: r.cover_accent, episodes_total: r.episodes_total, anilist_id: r.anilist_id, mal_id: r.mal_id, airing_status: r.airing_status, media_type: r.media_type },
    }))
  })

  ipcMain.handle('db:upsertAiringSchedule', (_e, data: any) => upsertAiring(data))

  ipcMain.handle('db:getFranchiseWatches', () => {
    const rows = query(`
      SELECT fw.*,
        root.id as root_id, root.title as root_title, root.cover_url as root_cover_url,
        rel.id as rel_id, rel.title as related_title, rel.cover_url as related_cover_url,
        rel.airing_status as related_airing_status, rel.episodes_total as related_episodes_total
      FROM franchise_watch fw
      JOIN anime root ON root.id = fw.root_anime_id
      JOIN anime rel ON rel.id = fw.related_anime_id
      WHERE fw.state != 'dismissed'
      ORDER BY fw.surfaced_at DESC
    `)
    return rows.map(r => ({
      id: r.id, root_anime_id: r.root_anime_id, related_anime_id: r.related_anime_id,
      relation_type: r.relation_type, release_status: r.release_status,
      start_date: r.start_date, surfaced_at: r.surfaced_at, state: r.state,
      root: { id: r.root_id, title: r.root_title, cover_url: r.root_cover_url },
      related: { id: r.rel_id, title: r.related_title, cover_url: r.related_cover_url, airing_status: r.related_airing_status, episodes_total: r.related_episodes_total },
    }))
  })

  ipcMain.handle('db:upsertFranchiseWatch', (_e, data: any) => {
    const { lastId } = run(`
      INSERT INTO franchise_watch (root_anime_id, related_anime_id, relation_type, release_status, start_date, state)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(root_anime_id, related_anime_id) DO UPDATE SET
        relation_type = excluded.relation_type,
        release_status = excluded.release_status,
        start_date = excluded.start_date,
        state = excluded.state
    `, [
      data.root_anime_id, data.related_anime_id, data.relation_type,
      data.release_status ?? null, data.start_date ?? null, data.state ?? 'watching',
    ])
    return lastId
  })

  ipcMain.handle('db:updateFranchiseWatchState', (_e, id: number, state: string) => {
    run('UPDATE franchise_watch SET state = ? WHERE id = ?', [state, id])
    return true
  })

  ipcMain.handle('db:addWatchEvent', (_e, data: any) => {
    const { lastId } = run(`
      INSERT INTO watch_event (anime_id, episode, source) VALUES (?, ?, ?)
    `, [data.anime_id, data.episode, data.source ?? 'manual'])
    return lastId
  })

  ipcMain.handle('db:getWatchEvents', (_e, animeId: number) => {
    return query('SELECT * FROM watch_event WHERE anime_id = ? ORDER BY watched_at DESC', [animeId])
  })

  ipcMain.handle('db:addNotInterested', (_e, animeId: number, reason?: string) => {
    const { lastId } = run(`
      INSERT OR REPLACE INTO not_interested (anime_id, reason) VALUES (?, ?)
    `, [animeId, reason ?? null])
    return lastId
  })

  ipcMain.handle('db:getNotInterested', () => {
    // AniList ids (what recommendations are keyed by), not local row ids.
    return query('SELECT a.anilist_id AS id FROM not_interested n JOIN anime a ON a.id = n.anime_id WHERE a.anilist_id IS NOT NULL').map(r => r.id)
  })

  ipcMain.handle('db:exportData', () => {
    try { flushSave() } catch { /* the export reads memory; the file is tried again later */ }
    const tables = ['anime', 'library_entry', 'airing_schedule', 'franchise_watch',
      'not_interested', 'pending_review', 'watch_event', 'app_state']
    const data: Record<string, any[]> = {}
    for (const table of tables) {
      data[table] = query(`SELECT * FROM ${table}`)
    }
    // Sign-in tokens and API keys stay on this machine (they are encrypted for it, and a backup file gets shared around).
    data.app_state = data.app_state.filter(r => !SECRET_STATE.includes(r.key))
    return JSON.stringify(data, null, 2)
  })

  ipcMain.handle('db:importData', (_e, json: string) => importBackup(json))

  ipcMain.handle('db:getStats', () => {
    const statusRows = query(`SELECT my_status, COUNT(*) as count FROM library_entry GROUP BY my_status`)
    const byStatus: Record<string, number> = {}
    let totalAnime = 0
    for (const r of statusRows) { byStatus[r.my_status] = r.count; totalAnime += r.count }

    const totalEpisodes = query(`SELECT COALESCE(SUM(progress), 0) as total FROM library_entry`)[0]?.total ?? 0
    const totalMinutes = query(`
      SELECT COALESCE(SUM(le.progress * ${MINUTES}), 0) as total
      FROM library_entry le JOIN anime a ON a.id = le.anime_id
    `)[0]?.total ?? 0

    // Genre breakdown
    const genreRows = query(`SELECT a.genres FROM library_entry le JOIN anime a ON a.id = le.anime_id WHERE a.genres IS NOT NULL`)
    const genreCounts: Record<string, number> = {}
    for (const row of genreRows) {
      let genres: string[]
      try { genres = JSON.parse(row.genres) } catch { genres = (row.genres as string).split(',').map((g: string) => g.trim()) }
      for (const g of genres) { if (g) genreCounts[g] = (genreCounts[g] || 0) + 1 }
    }
    const byGenre = Object.entries(genreCounts).map(([genre, count]) => ({ genre, count })).sort((a, b) => b.count - a.count)

    // Score distribution
    const scoreRows = query(`SELECT my_score, COUNT(*) as count FROM library_entry WHERE my_score IS NOT NULL AND my_score > 0 GROUP BY my_score ORDER BY my_score`)
    const scoreDistribution = scoreRows.map(r => ({ score: r.my_score, count: r.count }))

    // By year (finished_at year)
    const yearRows = query(`SELECT substr(finished_at, 1, 4) as year, COUNT(*) as count FROM library_entry WHERE finished_at IS NOT NULL GROUP BY year ORDER BY year DESC`)
    const byYear = yearRows.filter(r => r.year && r.year !== '0000').map(r => ({ year: Number(r.year), count: r.count }))

    // Recently completed
    const recentlyCompleted = query(`
      SELECT a.* FROM library_entry le JOIN anime a ON a.id = le.anime_id
      WHERE le.my_status = 'completed' ORDER BY le.finished_at DESC LIMIT 5
    `)

    // Personal mean score
    const meanRow = query(`SELECT AVG(my_score) as avg FROM library_entry WHERE my_score IS NOT NULL AND my_score > 0`)
    const meanScore = meanRow[0]?.avg ? Math.round(meanRow[0].avg * 10) / 10 : null

    // Watch pace: episodes per week over last 30 days
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ') // same format as watched_at
    const recentEvents = query(`SELECT COUNT(*) as count FROM watch_event WHERE watched_at >= ?`, [thirtyDaysAgo])
    const epsLast30 = recentEvents[0]?.count ?? 0
    const epsPerWeek = Math.round((epsLast30 / 30) * 7 * 10) / 10

    // Watch heatmap: daily episode counts for the last 365 days, keyed by the user's local day
    // (watched_at is stored in UTC; an evening episode must not land on the next or previous day).
    const oneYearAgo = new Date(Date.now() - 366 * 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ') // same format as watched_at
    const heatmapRows = query(`
      SELECT date(watched_at, 'localtime') as day, COUNT(*) as count
      FROM watch_event WHERE watched_at >= ?
      GROUP BY day ORDER BY day
    `, [oneYearAgo])
    const heatmap: Record<string, number> = {}
    for (const r of heatmapRows) { if (r.day) heatmap[r.day] = r.count }

    // Every local day with at least one watched episode, all time (watch streaks).
    const activeDays = query(`SELECT DISTINCT date(watched_at, 'localtime') as day FROM watch_event ORDER BY day`).map(r => r.day).filter(Boolean)

    const byStudio = query(`
      SELECT a.studio as studio, COUNT(*) as count FROM library_entry le JOIN anime a ON a.id = le.anime_id
      WHERE a.studio IS NOT NULL AND a.studio != '' GROUP BY a.studio ORDER BY count DESC, a.studio LIMIT 10
    `)

    // Titles per type (anime / tv / movie).
    const byType: Record<string, number> = {}
    for (const r of query('SELECT a.media_type AS t, COUNT(*) AS count FROM library_entry le JOIN anime a ON a.id = le.anime_id GROUP BY a.media_type')) byType[r.t] = r.count

    return { byType, totalAnime, totalEpisodes, totalHours: Math.round(totalMinutes / 60), byStatus, byGenre, byStudio, scoreDistribution, byYear, recentlyCompleted, meanScore, epsPerWeek, heatmap, activeDays }
  })

  // Rows for the year in review (aggregated by wrapped() in src/lib/stats.ts). Days are local, like the Stats page.
  ipcMain.handle('db:getWrapped', (_e, year: unknown) => {
    if (typeof year !== 'number' || !Number.isInteger(year) || year < 1970 || year > 2100) throw new Error('getWrapped: bad year')
    const y = String(year)
    const years = query(`
      SELECT strftime('%Y', watched_at, 'localtime') AS y FROM watch_event
      UNION SELECT substr(finished_at, 1, 4) FROM library_entry
      UNION SELECT substr(started_at, 1, 4) FROM library_entry
    `).map(r => Number(r.y)).filter(n => Number.isInteger(n) && n >= 1970 && n <= 2100).sort((a, b) => b - a)
    const events = query(`
      SELECT anime_id, episode, date(watched_at, 'localtime') AS day FROM watch_event
      WHERE strftime('%Y', watched_at, 'localtime') = ? ORDER BY watched_at, id
    `, [y])
    const shows = query(`
      SELECT a.id, a.title, a.title_en, a.cover_url, a.genres, a.studio, ${MINUTES} AS duration, a.media_type,
        le.my_score, le.my_status, le.started_at, le.finished_at
      FROM anime a LEFT JOIN library_entry le ON le.anime_id = a.id
      WHERE substr(le.finished_at, 1, 4) = ? OR substr(le.started_at, 1, 4) = ?
        OR a.id IN (SELECT anime_id FROM watch_event WHERE strftime('%Y', watched_at, 'localtime') = ?)
    `, [y, y, y])
    return { years, events, shows }
  })

  // The home-server blob (addresses + API keys) is read and written by the main process only: a renderer that could
  // write it could point a saved key at another address.
  // ponytail: 'accounts' and 'tmdb' stay readable here as before (ciphertext), but not writable (NO_RENDERER_WRITE).
  ipcMain.handle('db:getAppState', (_e, key: string) => {
    if (!stateKeyOk(key) || MAIN_ONLY_STATE.includes(key)) return null
    const rows = query('SELECT value FROM app_state WHERE key = ?', [key])
    return rows[0]?.value ?? null
  })

  ipcMain.handle('db:setAppState', (_e, key: string, value: string) => {
    if (!stateKeyOk(key) || MAIN_ONLY_STATE.includes(key) || NO_RENDERER_WRITE.includes(key)) return false
    run('INSERT OR REPLACE INTO app_state (key, value) VALUES (?, ?)', [key, value])
    return true
  })

  ipcMain.handle('db:search', (_e, q: string) => {
    const like = `%${q}%`
    return query(`
      SELECT * FROM anime
      WHERE title LIKE ? OR title_en LIKE ? OR title_jp LIKE ?
      ORDER BY title LIMIT 50
    `, [like, like, like])
  })

  // ---- FS handlers ----
  // The renderer never names a path: the main process shows the open / save dialog itself and does the reading or
  // writing (a compromised page could otherwise read or overwrite any file the user can).
  const MAX_READ = 50 * 1024 * 1024
  const filtersOf = (v: unknown) => Array.isArray(v) ? v.slice(0, 10).filter(f => typeof f?.name === 'string' && Array.isArray(f.extensions) && f.extensions.every((x: unknown) => typeof x === 'string'))
    .map(f => ({ name: String(f.name).slice(0, 100), extensions: f.extensions.slice(0, 10) })) : undefined
  ipcMain.handle('fs:openText', async (_e, filters?: unknown) => {
    const result = await dialog.showOpenDialog({ filters: filtersOf(filters) ?? [{ name: 'All Files', extensions: ['*'] }], properties: ['openFile'] })
    if (result.canceled || !result.filePaths[0]) return null
    const file = result.filePaths[0]
    if (fs.statSync(file).size > MAX_READ) throw new Error('That file is too large (over 50 MB)')
    const buf = fs.readFileSync(file)
    // MAL exports download as .xml.gz — unzip transparently (gzip magic bytes 1f 8b), never to more than 200 MB.
    if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) return zlib.gunzipSync(buf, { maxOutputLength: 4 * MAX_READ }).toString('utf-8')
    return buf.toString('utf-8')
  })
  ipcMain.handle('fs:saveText', async (_e, defaultName: unknown, content: unknown, filters?: unknown) => {
    if (typeof content !== 'string') throw new Error('Nothing to save')
    const result = await dialog.showSaveDialog({
      defaultPath: typeof defaultName === 'string' ? path.basename(defaultName) : undefined,
      filters: filtersOf(filters) ?? [{ name: 'All Files', extensions: ['*'] }],
    })
    if (result.canceled || !result.filePath) return false
    fs.writeFileSync(result.filePath, content, 'utf-8')
    return true
  })

  // ---- App handlers ----

  ipcMain.handle('app:getDataPath', () => {
    return app.getPath('userData')
  })
}

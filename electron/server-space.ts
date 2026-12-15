// Home server, disk space: what a request will take room from and which seasons it gets, more seasons of a series
// that is already there, removing a title's files from the server, and removing watched titles by itself (off unless
// switched on in Settings).
//
// Deleting is the one thing here that cannot be undone, so:
//  - a handler takes Home Media's own row id and a scope ('movie' / 'season' / 'series'), never a server id or a path;
//  - the server ids are read from the server right before the delete (never from the short memory) and are whole
//    numbers checked by mapSeries / mapMovieItem before they go into an address;
//  - nothing here writes to the library: the entry, its progress and its history stay as they are;
//  - the automatic rule is one pure function (cleanPlan) and removes at most CLEAN_BATCH things per run.
//
// API facts (Sonarr / Radarr OpenAPI v3 on GitHub `develop`, and the server source where the document says nothing):
//  GET  /api/v3/series?tvdbId=  · GET /api/v3/movie?tmdbId=           → a list (verified: both take the id as a query)
//  PUT  /api/v3/series/{id}  body: the whole SeriesResource             (verified; a season whose `monitored` changed
//                                                                        has its episodes set to match — SeriesService.UpdateSeries)
//  POST /api/v3/command      body: { name: 'SeasonSearch', seriesId, seasonNumber }   (fields verified in
//                                                                        SeasonSearchCommand; the name is the class name without "Command": assumed, the usual convention)
//  GET  /api/v3/episodefile?seriesId=  → files with id, seriesId, seasonNumber, size (verified)
//  DELETE /api/v3/episodefile/bulk  body: { episodeFileIds: number[] }  (verified; an empty list makes the server fail, so it is never sent)
//  DELETE /api/v3/series/{id}?deleteFiles=true&addImportListExclusion=false   (verified)
//  DELETE /api/v3/movie/{id}?deleteFiles=true&addImportExclusion=false        (verified)
import { CLEAN_LOG_STATE, CLEAN_RAN_STATE, CLEAN_STATE, getAppState, getCleanRows, getSeriesMates, getWatchEvents, setAppState } from './database'
import {
  ServerError, isReleasing, loadConfig, mapMovieItem, mapSeries, rootFor, savedSeason, seasonChoices, tvdbFor,
  type FolderSpace, type MovieInfo, type QueueItem, type SeriesInfo, type ServerContext, type ServerFailure,
} from './home-server'
import { flattenSeasons, loadSeasons } from './tmdb'

const int = (v: unknown, min: number, max: number): number | null => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
const num = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0
const DAY = 86_400_000

// ---------------------------------------------------------------- the automatic rule (pure)

export interface CleanSettings { on: boolean; days: number; keepScored: boolean }
export const CLEAN_DEFAULTS: CleanSettings = { on: false, days: 14, keepScored: true }
/** At most this many removals per run, whatever the rule finds: a mistake cannot empty the disk in one go. */
export const CLEAN_BATCH = 5
export const CLEAN_LOG_MAX = 50
/** "Keep titles I scored 8 or higher" (scores are 1–10). */
export const KEEP_SCORE = 8

/** Saved settings → checked ones. Anything that is not exactly `true` leaves removing off. */
export function checkClean(v: any): CleanSettings {
  return { on: v?.on === true, days: int(v?.days, 1, 3650) ?? CLEAN_DEFAULTS.days, keepScored: v?.keepScored !== false }
}

export interface CleanItem {
  animeId: number
  title: string
  scope: 'movie' | 'season'
  season?: number
  files: number
  /** Bytes (0 = the server does not say). */
  size: number
  /** When the last of it was watched (ms). */
  watchedAt: number
  /** What the rule judged — the title's TMDB (movie) / TheTVDB (series) id and the server's own id of it: the delete refuses anything else. */
  tmdbId?: number
  tvdbId?: number
  serverId: number
}

/** A stored watch time → ms. SQLite's own "YYYY-MM-DD HH:MM:SS" is UTC. Unreadable → NaN (which is never "long ago"). */
const when = (s: unknown): number => typeof s !== 'string' ? NaN : Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(s) ? `${s.replace(' ', 'T')}Z` : s)

export interface CleanInput {
  /** EVERY library row with its entry's my_status / my_score / progress / rewatch_count (database getCleanRows). */
  rows: any[]
  events: { anime_id: number; episode: number; watched_at: string | null }[]
  /** What the servers have; null = not set up, or not answering just now: nothing of that service is touched. */
  movies: Map<number, MovieInfo> | null
  series: Map<number, SeriesInfo> | null
  /** What is downloading; null = could not be asked: nothing of that service is touched. */
  queue: { sonarr: QueueItem[] | null; radarr: QueueItem[] | null }
  /** A TV show's regular seasons as Home Media counts them: the absolute episode numbers of each. */
  seasonsOf: (tmdbId: number) => { season: number; episodes: number[] }[]
  settings: Pick<CleanSettings, 'days' | 'keepScored'>
  now: number
}

/**
 * What the automatic clean-up would remove right now, longest-watched first. (Whether it is switched on, and the
 * batch limit, are the caller's: this is also the preview shown while it is off.)
 *
 *  - a MOVIE whose entry is Completed (progress 1), with a watch event, the newest one at least `days` days old;
 *  - a SEASON of a TV show / an anime entry that is one season, when the entry's PROGRESS is at or past the season's
 *    last episode, every one of its episodes has a watch event and the newest of those is at least `days` days old.
 *
 * Progress is what says "watched": watch events are history and stay when a title is marked unwatched or started
 * again, so events alone never qualify anything.
 *
 * Never:
 *  - a title that is not in the library, or whose entry is not Watching / Completed (a movie: Completed);
 *  - a title that is being watched again (Watching with a rewatch count), or whose progress is short of the season's end;
 *  - a title scored KEEP_SCORE or higher while `keepScored` is on;
 *  - a season of the server's series that several anime entries share (same TheTVDB series and season), unless
 *    every one of them qualifies by itself and together they are exactly the season's episodes;
 *  - anything with a download of it in the queue (in any state), or whose queue could not be read;
 *  - the latest season of a TV show that has not ended; an anime entry that has not ended;
 *  - anything whose match is not certain: no TMDB / TheTVDB id, an anime without one known season (or specials, or
 *    an anime movie), a season that Home Media and the server count differently (for an anime: a server season that
 *    holds more than this entry's episodes — it is shared with another entry);
 *  - anything without a file on the server, and anything with a watch time that cannot be read or lies in the future.
 */
export function cleanPlan(i: CleanInput): CleanItem[] {
  const seen = new Map<number, Map<number, number>>()
  for (const e of i.events) {
    const eps = seen.get(e.anime_id) ?? new Map<number, number>(), t = when(e.watched_at), old = eps.get(e.episode)
    // One unreadable time makes the episode "just watched": NaN wins over every other time.
    eps.set(e.episode, Number.isNaN(t) || Number.isNaN(old) ? NaN : Math.max(old ?? 0, t))
    seen.set(e.anime_id, eps)
  }
  const longAgo = (t: number) => Number.isFinite(t) && t <= i.now && i.now - t >= i.settings.days * DAY
  /** The newest watch time of these episodes; NaN when one of them was never watched (or has an unreadable time). */
  const newest = (id: number, episodes: number[]) => episodes.reduce((max, n) => Math.max(max, seen.get(id)?.get(n) ?? NaN), episodes.length ? 0 : NaN)
  const ended = (row: any) => row.airing_status === 'FINISHED' || row.airing_status === 'CANCELLED'
  const idOf = (row: any) => int(row?.id, 1, Number.MAX_SAFE_INTEGER), titleOf = (row: any) => typeof row?.title === 'string' ? row.title : ''
  const progress = (row: any) => int(row.progress, 0, 1e7) ?? 0
  const kept = (row: any) => { const score = Number(row.my_score); return i.settings.keepScored && Number.isFinite(score) && score >= KEEP_SCORE }
  /** In the list as Watching / Completed, and not being watched again (Start rewatch: Watching, a rewatch count, progress from 0). */
  const active = (row: any) => row.my_status === 'completed' || (row.my_status === 'watching' && !(Number(row.rewatch_count) > 0))
  const anime = (row: any) => row?.media_type !== 'movie' && row?.media_type !== 'tv'
  const out: CleanItem[] = []
  const shared = new Set<string>() // anime seasons already looked at (once for all the entries that are it)

  for (const row of i.rows) {
    const id = idOf(row), title = titleOf(row)
    if (!id || !title || !active(row) || kept(row)) continue
    if (row.media_type === 'movie') {
      const tmdbId = int(row.tmdb_id, 1, 2e9), movie = i.movies?.get(tmdbId ?? -1), queue = i.queue.radarr
      if (row.my_status !== 'completed' || progress(row) < 1 || !tmdbId || !movie?.hasFile || !queue || queue.some(q => q.refId === movie.id)) continue
      const at = newest(id, [...(seen.get(id)?.keys() ?? [])])
      if (longAgo(at)) out.push({ animeId: id, title, scope: 'movie', files: 1, size: movie.size, watchedAt: at, tmdbId, serverId: movie.id })
      continue
    }
    const tvdbId = int(row.tvdb_id, 1, 2e9), series = i.series?.get(tvdbId ?? -1), queue = i.queue.sonarr
    if (!tvdbId || !series || !queue) continue
    // The same series in the list both as a TV show and as anime entries: whose progress counts is not clear — left alone.
    if (i.rows.some(r => r?.tvdb_id === tvdbId && anime(r) !== anime(row) && r.media_type !== 'movie')) continue
    const free =(season: number) => !queue.some(q => q.refId === series.id && (q.season === null || q.season === season))
    if (row.media_type === 'tv') {
      const all = i.seasonsOf(int(row.tmdb_id, 1, 2e9) ?? -1).filter(s => s.season > 0)
      const latest = Math.max(0, ...all.map(s => s.season), ...series.seasons.map(s => s.season))
      for (const part of all) {
        if (!ended(row) && part.season === latest) continue
        const on = series.seasons.find(s => s.season === part.season)
        // Counted differently by Home Media and the server: not certain which episodes the files are.
        if (!on || on.have < 1 || !part.episodes.length || on.total !== part.episodes.length || !free(part.season)) continue
        if (progress(row) < Math.max(...part.episodes)) continue // not watched that far (any more)
        const at = newest(id, part.episodes)
        if (longAgo(at)) out.push({ animeId: id, title, scope: 'season', season: part.season, files: on.have, size: on.size, watchedAt: at, tvdbId, serverId: series.id })
      }
      continue
    }
    // An anime entry that is one season. Every library entry saved as that same season shares its files: all of them
    // must qualify (whatever their status — one that is planned, kept by its score or half watched protects the
    // season), and together they must be exactly the season as the server counts it.
    const season = int(row.tvdb_season, 1, 10_000), on = series.seasons.find(s => s.season === season)
    if (!season || shared.has(`${tvdbId}:${season}`)) continue
    shared.add(`${tvdbId}:${season}`)
    const mates = i.rows.filter(r => anime(r) && r?.tvdb_id === tvdbId && r.tvdb_season === season)
    let episodes = 0, at = 0
    const all = mates.every(m => {
      const mid = idOf(m), total = int(m.episodes_total, 1, 100_000)
      if (!mid || !titleOf(m) || !total || !active(m) || kept(m) || m.format === 'MOVIE' || !ended(m) || progress(m) < total) return false
      episodes += total
      at = Math.max(at, newest(mid, Array.from({ length: total }, (_, n) => n + 1))) // NaN stays NaN
      return true
    })
    if (!all || !on || on.have < 1 || on.total !== episodes || !free(season)) continue
    if (longAgo(at)) out.push({ animeId: id, title, scope: 'season', season, files: on.have, size: on.size, watchedAt: at, tvdbId, serverId: series.id })
  }
  return out.sort((a, b) => a.watchedAt - b.watchedAt || a.animeId - b.animeId || (a.season ?? 0) - (b.season ?? 0))
}

export interface CleanLogEntry { title: string; what: string; size: number; at: string }
/** The stored log → checked entries, newest first, never more than CLEAN_LOG_MAX. */
export function checkLog(v: unknown): CleanLogEntry[] {
  return (Array.isArray(v) ? v : []).flatMap((e): CleanLogEntry[] =>
    typeof e?.title === 'string' && typeof e.what === 'string' && typeof e.at === 'string' ? [{ title: e.title.slice(0, 300), what: e.what.slice(0, 60), size: num(e.size), at: e.at.slice(0, 40) }] : []).slice(0, CLEAN_LOG_MAX)
}

// ---------------------------------------------------------------- IPC

export type RemoveScope = 'movie' | 'season' | 'series'
export interface RemoveOption {
  scope: RemoveScope; season?: number; files: number; size: number
  /** It also holds episodes of other entries: a season shared with another entry, or — always, for an anime entry — the whole series. */
  shared?: boolean
  /** Whole series of an anime entry: the other library entries that are this series (their files go too). */
  others?: string[]
}
const what = (scope: RemoveScope, season?: number) => scope === 'movie' ? 'Movie' : scope === 'series' ? 'Whole series' : season ? `Season ${season}` : 'Specials'

/** What a delete must find on the server to go ahead (the automatic run: what its rule judged). */
export interface Expect { tmdbId?: number; tvdbId?: number; serverId: number; season?: number }

export function registerSpaceHandlers(ctx: ServerContext, deps: { handle: (channel: string, fn: (...args: any[]) => any) => void; now?: () => number }) {
  const { api, src, rowOf, fail, notify } = ctx
  const now = deps.now ?? Date.now
  const no = (reason: ServerFailure, message: string) => ({ ok: false as const, reason, message })
  // One change at a time per service: "read the series → send it back changed → delete" of two operations must not
  // interleave (a removal switching a season off while "Get more seasons" sends the series back from an older read
  // would switch it on again, and Sonarr would download what was just deleted). Everything is read inside the lock.
  const chain: Record<'sonarr' | 'radarr', Promise<unknown>> = { sonarr: Promise.resolve(), radarr: Promise.resolve() }
  const locked = <T>(svc: 'sonarr' | 'radarr', fn: () => Promise<T>): Promise<T> => { const p = chain[svc].then(fn, fn); chain[svc] = p.catch(() => {}); return p }
  const list = (v: unknown): any[] => { if (!Array.isArray(v)) throw new ServerError('bad-response', 'The server sent an answer Home Media does not understand'); return v }

  /** Read from the server right now (never the short memory): the raw resource, for sending back, and its checked form. */
  const freshMovie = async (tmdbId: unknown) => {
    const id = int(tmdbId, 1, 2e9)
    const raw = id ? list(await api.arr('radarr', '/api/v3/movie', { query: { tmdbId: id } })).find(m => m?.tmdbId === id) : null
    const info = raw ? mapMovieItem(raw) : null
    return raw && info ? { raw, info } : null
  }
  const freshSeries = async (tvdbId: number) => {
    const raw = list(await api.arr('sonarr', '/api/v3/series', { query: { tvdbId } })).find(s => s?.tvdbId === tvdbId)
    const info = raw ? mapSeries(raw) : null
    return raw && info ? { raw, info } : null
  }
  /** A TV / anime row → its TVDB series id and, for an anime, the one season the entry is (null = not one season / not known). */
  const seriesOf = async (row: any): Promise<{ tvdb: number; anime: boolean; season: number | null }> => {
    const anime = row.media_type !== 'tv'
    if (anime && row.format === 'MOVIE') throw new ServerError('not-found', ctx.ANIME_MOVIE)
    const { tvdb, map } = await tvdbFor(row, src)
    if (!tvdb) throw new ServerError('not-found', ctx.unmatched(row).note!)
    return { tvdb, anime, season: anime ? map ? map.season : savedSeason(row) : null }
  }
  const changed = (svc: 'sonarr' | 'radarr') => { api.clear(svc); api.clear('jellyfin'); notify() }

  // What "Get this" will do, for its confirmation: the folder and the room on its disk (a warning only: unknown or
  // low space never stops a request) and, for a series, the seasons to choose from. For a series that is already in
  // Sonarr: its seasons with what is watched for and downloaded ("Get more seasons").
  deps.handle('server:plan', async (_e, id: unknown) => {
    const row = rowOf(id)
    if (!row) return no('not-found', 'No such title')
    const movie = row.media_type === 'movie', svc = movie ? 'radarr' : 'sonarr', c = loadConfig()[svc]
    try {
      if (!c) throw new ServerError('not-set', `${movie ? 'Radarr' : 'Sonarr'} is not set up yet`)
      const folder = rootFor(c, row) ?? null
      const space: FolderSpace | null = folder ? (await api.space(svc).catch((): FolderSpace[] => [])).find(f => f.path === folder) ?? null : null
      if (movie) return { ok: true as const, service: svc, folder, space }
      const { tvdb, anime, season } = await seriesOf(row)
      const have = await freshSeries(tvdb)
      const found = have?.raw ?? await api.lookupSeries(tvdb)
      const choices = seasonChoices(found.seasons, anime, season)
      return {
        ok: true as const, service: svc, folder, space, exists: !!have, ...(!have && !await api.seasonChoice() ? { wholeOnly: true } : {}), entrySeason: anime ? season : undefined, releasing: isReleasing(row, found),
        // "Watched for" is the series' switch AND the season's: a season flag of a series that is switched off does nothing.
        seasons: choices.map(s => { const on = have?.info.seasons.find(x => x.season === s.season); return { ...s, ...(have ? { ticked: false, monitored: have.info.monitored && !!on?.monitored, have: on?.have ?? 0 } : {}) } }),
      }
    } catch (e) { return fail(e) }
  })

  // More seasons of a series that is already in Sonarr: they are set to be watched for (the whole series is sent back
  // with those flags changed), then a search is started for each.
  deps.handle('server:moreSeasons', async (_e, id: unknown, seasonsIn: unknown) => {
    const row = rowOf(id)
    if (!row || row.media_type === 'movie') return no('not-found', 'No such series')
    try {
      const { tvdb } = await seriesOf(row)
      return await locked('sonarr', async () => {
        const s = await freshSeries(tvdb)
        if (!s) throw new ServerError('not-found', 'That series is not in Sonarr')
        const asked = Array.isArray(seasonsIn) ? [...new Set<unknown>(seasonsIn.slice(0, 500))] : [null]
        if (!asked.length || asked.some(n => !s.info.seasons.some(x => x.season === n))) throw new ServerError('rejected', 'That is not a season of this series')
        const add = (asked as number[]).filter(n => !(s.info.monitored && s.info.seasons.find(x => x.season === n)!.monitored)).sort((a, b) => a - b)
        if (!add.length) throw new ServerError('rejected', 'Sonarr is already watching for those seasons')
        // A series that is switched off in Sonarr can still carry season flags from before: switching the series on
        // would bring all of those to life. Only what was asked for goes on; the rest is switched off first.
        const off = s.info.monitored ? [] : s.info.seasons.filter(x => x.monitored && !add.includes(x.season)).map(x => x.season)
        try {
          await api.arr('sonarr', `/api/v3/series/${s.info.id}`, { method: 'PUT', body: { ...s.raw, monitored: true, seasons: s.raw.seasons.map((x: any) => add.includes(x?.seasonNumber) ? { ...x, monitored: true } : off.includes(x?.seasonNumber) ? { ...x, monitored: false } : x) } })
        } finally { changed('sonarr') }
        const failed: number[] = []
        for (const seasonNumber of add) await api.arr('sonarr', '/api/v3/command', { body: { name: 'SeasonSearch', seriesId: s.info.id, seasonNumber } }).catch(() => { failed.push(seasonNumber) })
        const names = (l: number[]) => l.map(n => n || 'specials').join(', ')
        const also = off.length ? ` (the series was switched off in Sonarr: it is on again, with season ${names(off)} switched off so that only what you asked for is fetched)` : ''
        return failed.length
          ? no('unreachable', `Sonarr now watches for season ${names(add)} of ${s.info.title}${also}, but the search for season ${names(failed)} could not be started — start it in Sonarr`)
          : { ok: true as const, message: `${s.info.title}: Sonarr is searching for season ${names(add)} now${also}` }
      })
    } catch (e) { return fail(e) }
  })

  /** What can be removed of a row, as the server has it right now. */
  async function removable(row: any): Promise<{ service: 'sonarr' | 'radarr'; title: string; options: RemoveOption[]; movie?: MovieInfo; series?: { raw: any; info: SeriesInfo } }> {
    if (row.media_type === 'movie') {
      const m = await freshMovie(row.tmdb_id)
      if (!m) throw new ServerError('not-found', 'That movie is not in Radarr')
      return { service: 'radarr', title: m.info.title, movie: m.info, options: [{ scope: 'movie', files: m.info.hasFile ? 1 : 0, size: m.info.size }] }
    }
    const { tvdb, anime, season } = await seriesOf(row)
    const s = await freshSeries(tvdb)
    if (!s) throw new ServerError('not-found', 'That series is not in Sonarr')
    // An anime entry: its own season only. A TV show: any season that has files.
    const seasons = s.info.seasons.filter(x => anime ? x.season === season : x.have > 0)
    const total = int(row.episodes_total, 1, 100_000)
    // An anime entry's season is shared when another library entry is saved as that same season, when the server's
    // season holds more episodes than the entry, or when the entry's own count is not known (it cannot be ruled out).
    const mates = anime && season !== null ? getSeriesMates(tvdb, row.id, season) : []
    return {
      service: 'sonarr', title: s.info.title, series: s,
      options: [
        ...seasons.map((x): RemoveOption => ({ scope: 'season', season: x.season, files: x.have, size: x.size, ...(anime && (!total || x.total > total || mates.length) ? { shared: true, ...(mates.length ? { others: mates } : {}) } : {}) })),
        {
          scope: 'series', files: s.info.seasons.reduce((n, x) => n + x.have, 0), size: num(s.raw.statistics?.sizeOnDisk) || s.info.seasons.reduce((n, x) => n + x.size, 0),
          // An anime entry is usually ONE season of the server's series: the whole series is also the other entries' files.
          ...(anime ? { shared: true, others: getSeriesMates(tvdb, row.id) } : {}),
        },
      ],
    }
  }

  /**
   * Delete from the server. Everything is read again here, so the ids are the server's own of this moment. `scope`
   * must be one the row has right now (a movie row: 'movie' only), and a season one of the seasons offered for it
   * (for an anime entry only its own season is: another number is refused; none sent means that one).
   * A season: its files are listed (none → refused, nothing changes), then it is set to not be watched for (otherwise
   * Sonarr would fetch it again) — if that fails nothing is deleted — then the files are deleted in one request. The
   * series and its other seasons stay.
   */
  type Removed = { title: string; what: string; files: number; size: number }
  const remove = (row: any, scope: unknown, seasonIn?: unknown, expect?: Expect) => locked(row.media_type === 'movie' ? 'radarr' : 'sonarr', () => removeNow(row, scope, seasonIn, expect))
  /**
   * `expect` (the automatic run): what its rule judged. The delete goes ahead only if what is found now — after the
   * title was matched again — is that same title, that same server item and that same season.
   * `partial`: the season was switched off but its files are still there.
   */
  async function removeNow(row: any, scope: unknown, seasonIn?: unknown, expect?: Expect): Promise<{ ok: true; message: string; removed: Removed } | { ok: false; reason: ServerFailure; message: string; partial?: Removed }> {
    try {
      const r = await removable(row)
      const option = r.options.find(o => o.scope === scope && (scope !== 'season' || o.season === seasonIn || (seasonIn === undefined && r.options.filter(x => x.scope === 'season').length === 1)))
      if (!option) throw new ServerError('rejected', 'That cannot be removed from the server (it is not there, or not a part of this title)')
      if (expect && !(r.movie
        ? option.scope === 'movie' && r.movie.tmdbId === expect.tmdbId && r.movie.id === expect.serverId
        : option.scope === 'season' && r.series!.info.tvdbId === expect.tvdbId && r.series!.info.id === expect.serverId && option.season === expect.season))
        throw new ServerError('rejected', 'The server no longer has this title as it was when it was judged — nothing was removed')
      const removed: Removed = { title: r.title, what: what(option.scope, option.season), files: option.files, size: option.size }
      try {
        if (r.movie) await api.arr('radarr', `/api/v3/movie/${r.movie.id}`, { method: 'DELETE', query: { deleteFiles: true, addImportExclusion: false }, empty: true })
        else if (option.scope === 'series') await api.arr('sonarr', `/api/v3/series/${r.series!.info.id}`, { method: 'DELETE', query: { deleteFiles: true, addImportListExclusion: false }, empty: true })
        else {
          const { raw, info } = r.series!, season = option.season!
          const files = list(await api.arr('sonarr', '/api/v3/episodefile', { query: { seriesId: info.id } })).filter(f => f?.seriesId === info.id && f.seasonNumber === season && int(f.id, 1, 2e9))
          // Nothing to delete is not a removal: nothing is changed, said as such (and never logged by the automatic run).
          if (!files.length) throw new ServerError('rejected', `There are no files of ${removed.what.toLowerCase()} of ${r.title} on the server`)
          if (info.seasons.find(x => x.season === season)!.monitored)
            await api.arr('sonarr', `/api/v3/series/${info.id}`, { method: 'PUT', body: { ...raw, seasons: raw.seasons.map((x: any) => x?.seasonNumber === season ? { ...x, monitored: false } : x) } })
          else {
            // Switching a season off switches its episodes off with it; a season that is off already can still have
            // episodes monitored one by one (My List's rolling, electron/server-list.ts): those are switched off here.
            const on = list(await api.arr('sonarr', '/api/v3/episode', { query: { seriesId: info.id } }))
              .filter(e => e?.seasonNumber === season && e.monitored === true && int(e.id, 1, 2e9)).map(e => e.id)
            if (on.length) await api.arr('sonarr', '/api/v3/episode/monitor', { method: 'PUT', body: { episodeIds: on, monitored: false }, empty: true })
          }
          try {
            await api.arr('sonarr', '/api/v3/episodefile/bulk', { method: 'DELETE', body: { episodeFileIds: files.map(f => f.id) }, empty: true })
            removed.files = files.length
            removed.size = files.reduce((n, f) => n + num(f.size), 0) || removed.size
          } catch (e) {
            return { ...no(fail(e).reason, `${removed.what} of ${r.title} is no longer watched for in Sonarr, but its files were NOT deleted: ${fail(e).message}`), partial: removed }
          }
        }
      } finally { changed(r.service) }
      return { ok: true, removed, message: `${removed.what === 'Movie' ? r.title : `${removed.what} of ${r.title}`} was removed from the server (${removed.files} ${removed.files === 1 ? 'file' : 'files'})` }
    } catch (e) { return fail(e) }
  }

  // What "Remove from server" would delete: asked from the server now, for the confirmation.
  deps.handle('server:removePlan', async (_e, id: unknown) => {
    const row = rowOf(id)
    if (!row) return no('not-found', 'No such title')
    try {
      const r = await removable(row), serverId = r.movie?.id ?? r.series!.info.id
      // A download of it in the queue: removing is still allowed, but the download would bring the files back.
      const downloading = (await api.queue(r.service).catch((): QueueItem[] => [])).some(q => q.refId === serverId)
      return { ok: true as const, service: r.service, title: r.title, options: r.options, ...(downloading ? { downloading: true } : {}) }
    } catch (e) { return fail(e) }
  })
  deps.handle('server:remove', async (_e, id: unknown, scope: unknown, season?: unknown) => {
    const row = rowOf(id)
    if (!row) return no('not-found', 'No such title')
    if (scope !== 'movie' && scope !== 'season' && scope !== 'series') return no('rejected', 'Unknown choice')
    const r = await remove(row, scope, season === undefined || season === null ? undefined : season)
    return r.ok ? { ok: true as const, message: r.message } : no(r.reason, r.message)
  })

  // ---- removing watched titles automatically

  /** The Sonarr / Radarr addresses as saved now: switching the clean-up on is a yes for exactly these. */
  const addresses = () => { const c = loadConfig(); return { sonarr: c.sonarr?.url ?? null, radarr: c.radarr?.url ?? null } }
  const stored = (): any => { try { return JSON.parse(getAppState(CLEAN_STATE) ?? 'null') } catch { return null } }
  /** It was switched on for the servers that are set up now (an address added, changed or removed since → no). */
  const agreed = (): boolean => { const f = stored()?.for, a = addresses(); return !!(a.sonarr || a.radarr) && !!f && f.sonarr === a.sonarr && f.radarr === a.radarr }
  /** `on` only while it holds for the present servers: otherwise it is paused and reads as off everywhere. */
  const settings = (): CleanSettings => { const s = checkClean(stored()); return { ...s, on: s.on && agreed() } }
  const paused = (): boolean => checkClean(stored()).on && !agreed()
  const log = (): CleanLogEntry[] => { try { return checkLog(JSON.parse(getAppState(CLEAN_LOG_STATE) ?? '[]')) } catch { return [] } }
  const logged = (entry: CleanLogEntry) => setAppState(CLEAN_LOG_STATE, JSON.stringify([entry, ...log()].slice(0, CLEAN_LOG_MAX)))
  const seasonsOf = (tmdbId: number) => {
    const by = new Map<number, number[]>()
    for (const e of flattenSeasons(loadSeasons(tmdbId))) by.set(e.season, [...(by.get(e.season) ?? []), e.number])
    return [...by].map(([season, episodes]) => ({ season, episodes }))
  }
  /**
   * What the rule finds now. A service that is not set up or does not answer contributes nothing; with `strict`, a
   * service that is set up but does not answer makes it null (the run is not a completed one). The queue is asked
   * whole (queueAll): one too long to read in full counts as not answered.
   */
  async function plan(strict = false): Promise<CleanItem[] | null> {
    const cfg = loadConfig(), s = !!cfg.sonarr, r = !!cfg.radarr
    if (!s && !r) return []
    const [series, movies, sq, rq] = await Promise.all([
      s ? api.series().catch(() => null) : null, r ? api.movies().catch(() => null) : null,
      s ? api.queueAll('sonarr').catch(() => null) : null, r ? api.queueAll('radarr').catch(() => null) : null,
    ])
    if (strict && ((s && (!series || !sq)) || (r && (!movies || !rq)))) return null
    return cleanPlan({ rows: getCleanRows(), events: getWatchEvents(), movies, series, queue: { sonarr: sq, radarr: rq }, seasonsOf, settings: settings(), now: now() })
  }

  let running = false, retryAt = 0
  /**
   * One run: nothing at all (no request either) unless it is switched on for the servers that are set up now and the
   * last completed run (saved) was a day or more ago — switching it on and importing a backup both count as a run, so
   * the first removal is a day away. Then at most CLEAN_BATCH removals, through the same delete as "Remove from
   * server" told what the rule judged (`expect`), each written to the log under the SERVER's title. A run is
   * completed — and its time saved — once every server that is set up has answered what it has and what it is
   * downloading (nothing to remove, or removals that then fail, still count). When one does not answer nothing is
   * removed and nothing saved: tried again an hour later at the earliest.
   * Returns what the user has to be told: the removals, and any season left switched off with its files still there.
   */
  async function runClean(): Promise<CleanLogEntry[]> {
    const t = now()
    if (running || !settings().on || t < retryAt) return []
    // At most once a day, also across restarts (the timer in main only asks more often than that).
    const last = Number(getAppState(CLEAN_RAN_STATE))
    if (Number.isFinite(last) && last <= t && t - last < DAY) return []
    running = true
    const done: CleanLogEntry[] = []
    try {
      api.clear('sonarr'); api.clear('radarr') // decided on what the servers say now
      const items = await plan(true).catch(() => null)
      if (!items) { retryAt = t + 3_600_000; return done }
      setAppState(CLEAN_RAN_STATE, String(t))
      for (const item of items.slice(0, CLEAN_BATCH)) {
        if (!settings().on) break // switched off (or a server changed) while it ran
        const row = rowOf(item.animeId)
        // A movie, or one season: the whole-series delete is never used here (for an anime it would take other entries' files).
        if (!row || !(item.scope === 'movie' || (item.scope === 'season' && item.season !== undefined))) continue
        const r = await remove(row, item.scope, item.season, { tmdbId: item.tmdbId, tvdbId: item.tvdbId, serverId: item.serverId, season: item.season })
        const at = new Date(now()).toISOString()
        const entry = r.ok ? { title: r.removed.title, what: r.removed.what, size: r.removed.size, at }
          : r.partial ? { title: r.partial.title, what: `${r.partial.what} — files NOT deleted, no longer watched for`, size: 0, at } : null
        if (entry) { done.push(entry); logged(entry) }
      }
    } catch { /* tried again at the next run */ } finally { running = false }
    return done
  }

  const view = async () => {
    const cfg = loadConfig(), all = await plan().catch(() => null) ?? [], on = settings().on, last = Number(getAppState(CLEAN_RAN_STATE))
    return {
      settings: settings(), configured: !!cfg.sonarr || !!cfg.radarr, log: log(), batch: CLEAN_BATCH, keepScore: KEEP_SCORE,
      // Switched on for other servers than the ones set up now: it does nothing until it is switched on again.
      paused: paused(),
      /** The earliest time of the next run while it is on (null = at the next check). */
      nextRun: on && Number.isFinite(last) && last + DAY > now() && last <= now() ? new Date(last + DAY).toISOString() : null,
      // The preview: what the next run would remove, also while it is switched off.
      preview: all.slice(0, CLEAN_BATCH).map(p => ({ title: p.title, what: what(p.scope, p.season), size: p.size, watchedAt: new Date(p.watchedAt).toISOString() })),
      more: Math.max(0, all.length - CLEAN_BATCH),
    }
  }
  deps.handle('server:clean', () => view())
  // Switching it on is a yes for the servers set up at that moment, and counts as a run: nothing is removed for a
  // day. Without Sonarr and Radarr it cannot be switched on. Changing the days or the score rule while it is on
  // keeps the yes as it was given.
  deps.handle('server:setClean', (_e, input: unknown) => {
    const was = settings().on, a = addresses(), next = checkClean(input)
    next.on = next.on && !!(a.sonarr || a.radarr)
    if (next.on && !was) setAppState(CLEAN_RAN_STATE, String(now()))
    setAppState(CLEAN_STATE, JSON.stringify({ ...next, ...(next.on ? { for: a } : {}) }))
    return view()
  })

  return { runClean }
}

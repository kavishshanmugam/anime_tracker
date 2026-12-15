// My List and the home server. Adding a title to My List asks the server for it: a movie goes to Radarr as with "Get
// this"; a TV show or an anime goes to Sonarr with nothing monitored, and then only the next AHEAD episodes not watched
// yet are monitored and searched for. While the app runs that stays true ("rolling"): when an episode is watched — in
// Home Media (its progress: the Jellyfin player, "mark watched") or in Jellyfin itself (its played flag, so watching on
// the TV's own Jellyfin app counts too) — the next one is monitored and searched for, across seasons, up to the last
// episode that has aired; a newly aired one is picked up by the next check. Removing a title from My List stops what is
// still to come (unmonitor); what is already on the disk is the user's choice (src/components/MyListRemove.tsx).
//
// Which titles roll: the ones added through My List (FOLLOW, app_state), while their entry is in My List.
// Sonarr API (v3 and v4):
//  POST /api/v3/series with addOptions.monitor 'none'   → every episode unmonitored (MonitorTypes.None)
//  GET  /api/v3/episode?seriesId=                        → id, seasonNumber, episodeNumber, hasFile, monitored, airDateUtc
//  PUT  /api/v3/episode/monitor  { episodeIds, monitored }
//  POST /api/v3/command          { name: 'EpisodeSearch', episodeIds }
// Assumed, not tried on a real server: an episode monitored inside a season that is not monitored is still grabbed by
// Sonarr's RSS sync (MonitoredEpisodeSpecification looks at the episode and the series, not the season).
import { getAppState, getEntryRow, getServerRows, onEntryChanged, setAppState } from './database'
import { ServerError, loadConfig, mapMovieItem, mapSeries, rootFor, tvdbFor, type AnimeMap, type ServerContext } from './home-server'
import { recordRequest } from './server-watch'
import { flattenSeasons, loadSeasons, seasonEpisodeOf, type FlatEpisode } from './tmdb'
import type { JfEpisode } from './jellyfin-play'

const int = (v: unknown, min: number, max: number): number | null => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
const MAX_ID = 2_000_000_000

/** Episodes kept downloaded (or on their way) beyond the last one watched. */
export const AHEAD = 2
/** My List statuses. Mirrored in src/lib/mylist.ts. */
export const LISTED = ['watching', 'plan_to_watch']
const FOLLOW = 'server_follow'

// ---------------------------------------------------------------- the rule (pure)

export interface ListEp { id: number; season: number; episode: number; hasFile: boolean; monitored: boolean; /** ms; null = no air date. */ air: number | null }
/** A place in a series: the last episode watched. null = nothing watched (from the first episode). */
export type Pos = { season: number; episode: number } | null

/** Sonarr's GET /api/v3/episode?seriesId= → what the rule needs. */
export function mapListEpisodes(raw: unknown): ListEp[] {
  return (Array.isArray(raw) ? raw.slice(0, 20_000) : []).flatMap((e: any): ListEp[] => {
    const id = int(e?.id, 1, MAX_ID), season = int(e?.seasonNumber, 0, 10_000), episode = int(e?.episodeNumber, 0, 100_000)
    const air = typeof e?.airDateUtc === 'string' ? Date.parse(e.airDateUtc) : NaN
    return id && season !== null && episode !== null ? [{ id, season, episode, hasFile: e.hasFile === true, monitored: e.monitored === true, air: Number.isFinite(air) ? air : null }] : []
  })
}

const after = (e: { season: number; episode: number }, p: Pos) => !p || e.season > p.season || (e.season === p.season && e.episode > p.episode)
/** The later of two places. */
export const later = (a: Pos, b: Pos): Pos => !a ? b : !b ? a : after(b, a) ? b : a

/**
 * Which episodes to monitor (and search for) so that the `ahead` episodes after `from` are downloaded or on their way.
 * Specials (season 0) never count. Counting goes across seasons and stops at the first episode that has not aired (or
 * has no air date), or past `until` (an anime entry's last mapped episode: a sequel not on the list): nothing past it is fetched; once it airs, the next check picks it up. An episode missing from the
 * list (a gap in the numbering) is simply not there. One that already has a file, or is already monitored, counts and
 * is left as it is.
 */
export function nextEpisodes(eps: ListEp[], from: Pos, now: number, ahead = AHEAD, until: Pos = null): { window: ListEp[]; monitor: number[] } {
  const window: ListEp[] = []
  for (const e of eps.filter(x => x.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode)) {
    if (!after(e, from)) continue
    if (e.air === null || e.air > now || (until && after(e, until))) break
    window.push(e)
    if (window.length >= ahead) break
  }
  return { window, monitor: window.filter(e => !e.monitored && !e.hasFile).map(e => e.id) }
}

/**
 * The last episode watched according to Home Media's progress, as a place in the TheTVDB series. undefined = cannot
 * be told (a TV show whose seasons are not loaded yet, an anime without a mapping): nothing is fetched rather than the
 * wrong episodes.
 *  - a TV show: progress counts episodes across seasons (TMDB's, which TheTVDB usually numbers the same);
 *  - an anime entry: through ani.zip's mapping of its episodes only (as jellyfin-play.ts, nothing is guessed without one).
 */
export function appPosition(row: any, progress: number, flat: FlatEpisode[], map: AnimeMap | null): Pos | undefined {
  if (row.media_type === 'tv') return progress > 0 ? seasonEpisodeOf(flat, progress) ?? undefined : null
  if (!map?.eps.size) return undefined
  if (progress > 0) return map.eps.get(progress) ?? undefined
  const first = map.eps.get(1)
  return first ? { season: first.season, episode: first.episode - 1 } : undefined
}

/** The last episode played in Jellyfin (its played flag), specials left out. */
export function playedPosition(eps: Pick<JfEpisode, 'season' | 'episode' | 'end' | 'played'>[]): Pos {
  return eps.filter(e => e.played && e.season > 0).reduce<Pos>((p, e) => later(p, { season: e.season, episode: e.end }), null)
}

// ---------------------------------------------------------------- storage

const loadIds = (key: string): number[] => {
  try { const v = JSON.parse(getAppState(key) ?? '[]'); return Array.isArray(v) ? v.filter(n => !!int(n, 1, Number.MAX_SAFE_INTEGER)).slice(0, 2000) : [] } catch { return [] }
}
const saveIds = (key: string, ids: number[]) => setAppState(key, JSON.stringify([...new Set(ids)].slice(0, 2000)))
export const loadFollowed = () => loadIds(FOLLOW)
const saveFollowed = (ids: number[]) => saveIds(FOLLOW, ids)
/**
 * Titles removed from My List whose server could not yet be told to stop (unmonitor failed): retried by every rollAll
 * until it goes through. They are no longer followed, so nothing new is asked for them meanwhile.
 */
const STOPPING = 'server_follow_stopping'
export const loadStopping = () => loadIds(STOPPING)
const saveStopping = (ids: number[]) => saveIds(STOPPING, ids)
/** Followed series that Sonarr already monitored before My List followed them: removing them only unfollows (never unmonitors). */
const ADOPTED = 'server_follow_adopted'
export const loadAdopted = () => loadIds(ADOPTED)
/**
 * The furthest place each followed row has rolled from (`rw` = its rewatch count then): rolling only moves forward, so
 * an episode deleted from the server (or one whose played flag is gone) is not fetched again. A rewatch starts afresh.
 */
const POS = 'server_follow_pos'
type Kept = { season: number; episode: number; rw: number }
const loadPos = (): Record<string, Kept> => {
  try { const v = JSON.parse(getAppState(POS) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}
const savePos = (id: number, p: Kept | null) => { const all = loadPos(); if (p) all[id] = p; else delete all[id]; setAppState(POS, JSON.stringify(all)) }
export const keptPosition = (id: number): Kept | null => loadPos()[id] ?? null

// ---------------------------------------------------------------- IPC + timer

export function registerListHandlers(ctx: ServerContext, deps: {
  handle: (channel: string, fn: (...args: any[]) => any) => void
  /** Jellyfin's episodes of a TheTVDB series with their played flags (jellyfin-play.ts); null = not there. */
  jellyfin?: (tvdb: number) => Promise<JfEpisode[] | null>
  now?: () => number
  /** Run later (tests run it at once or never). */
  later?: (fn: () => unknown, ms: number) => void
}) {
  const { api, src, fail, notify } = ctx
  const now = deps.now ?? Date.now
  const soon = deps.later ?? ((fn, ms) => { setTimeout(fn, ms) })
  const list = (v: unknown): any[] => { if (!Array.isArray(v)) throw new ServerError('bad-response', 'The server sent an answer Home Media does not understand'); return v }
  const findSeries = async (tvdb: number) => {
    const raw = list(await api.arr('sonarr', '/api/v3/series', { query: { tvdbId: tvdb } })).find(s => s?.tvdbId === tvdb)
    const info = raw ? mapSeries(raw) : null
    return raw && info ? { raw, info } : null
  }
  const findMovie = async (tmdb: number) => {
    const raw = list(await api.arr('radarr', '/api/v3/movie', { query: { tmdbId: tmdb } })).find(m => m?.tmdbId === tmdb)
    const info = raw ? mapMovieItem(raw) : null
    return raw && info ? { raw, info } : null
  }
  const label = (e: ListEp) => `S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')}`

  /**
   * One rolling step for a followed row: monitor and search for what nextEpisodes says. null = nothing to do (not
   * followed / not in My List / not a series / not on the server / place unknown).
   */
  // One step per row at a time: rollAll, an entry change and the retries after an add never send the same request twice.
  const inFlight = new Set<number>()
  async function roll(id: number): Promise<{ monitor: ListEp[]; window: ListEp[] } | null> {
    if (inFlight.has(id)) return null
    inFlight.add(id)
    try { return await rollOnce(id) } finally { inFlight.delete(id) }
  }
  async function rollOnce(id: number): Promise<{ monitor: ListEp[]; window: ListEp[] } | null> {
    const row = ctx.rowOf(id), entry = getEntryRow(id)
    if (!row || row.media_type === 'movie' || !entry || !LISTED.includes(entry.my_status) || !loadConfig().sonarr || !loadFollowed().includes(id)) return null
    const anime = row.media_type !== 'tv'
    const { tvdb, map } = await tvdbFor(row, src)
    // An anime without ani.zip's mapping: where its episodes sit in the TheTVDB series is not known, so nothing is guessed.
    if (!tvdb || (anime && !map?.eps.size)) return null
    const series = await findSeries(tvdb)
    if (!series) return null
    const eps = mapListEpisodes(await api.arr('sonarr', '/api/v3/episode', { query: { seriesId: series.info.id } }))
    const flat = !anime && row.tmdb_id ? flattenSeasons(loadSeasons(row.tmdb_id)) : []
    const mine = appPosition(row, int(entry.progress, 0, 1e7) ?? 0, flat, map)
    // A rewatch (Watching again, progress back to 0): Jellyfin's played flags are from the first time round.
    const rw = int(entry.rewatch_count, 0, 1e7) ?? 0, rewatching = rw > 0 && entry.my_status === 'watching'
    const played = rewatching ? null : playedPosition(await deps.jellyfin?.(tvdb).catch(() => null) ?? [])
    const k = keptPosition(id), season = int(k?.season, 0, 10_000), episode = int(k?.episode, 0, 100_000)
    const kept: Pos = k && k.rw === rw && season !== null && episode !== null ? { season, episode } : null
    if (mine === undefined && !played && !kept) return null
    const from = later(later(mine ?? null, played), kept)
    if (from && after(from, kept)) savePos(id, { ...from, rw })
    // An anime entry stops at its own last episode (a sequel is its own entry on the list).
    const until = anime ? [...map!.eps.values()].reduce<Pos>((p, e) => later(p, e), null) : null
    const { window, monitor } = nextEpisodes(eps, from, now(), AHEAD, until)
    if (monitor.length) {
      try {
        await api.arr('sonarr', '/api/v3/episode/monitor', { method: 'PUT', body: { episodeIds: monitor, monitored: true }, empty: true })
        await api.arr('sonarr', '/api/v3/command', { body: { name: 'EpisodeSearch', episodeIds: monitor } })
      } finally { api.clear('sonarr'); notify() }
    }
    return { window, monitor: window.filter(e => monitor.includes(e.id)) }
  }

  let rolling = false
  /** Every followed row, one after the other (a few minutes apart, from main.ts; a start catches up). */
  async function rollAll() {
    if (rolling || (!loadConfig().sonarr && !loadConfig().radarr)) return
    rolling = true
    try {
      for (const id of loadStopping()) await stop(id).catch(() => null)
      for (const id of loadFollowed()) await roll(id).catch(() => null)
    } finally { rolling = false }
  }
  // Watched in Home Media (the player, "mark watched", +1): that row's step, a moment later (several changes in a row are one step).
  const waiting = new Set<number>()
  onEntryChanged(id => {
    if (waiting.has(id) || !loadFollowed().includes(id)) return
    waiting.add(id)
    soon(() => { waiting.delete(id); return roll(id).catch(() => null) }, 3000)
  })

  // Added to My List (the renderer has written the entry): ask the server for it. Without a server, or without the
  // folder / quality picked, it is only listed and the answer says so.
  // A second add of the same title while the first is still asking the server gets the first one's answer (no double request).
  const adding = new Map<unknown, Promise<unknown>>()
  deps.handle('list:add', (_e, idIn: unknown) => {
    const key = int(idIn, 1, Number.MAX_SAFE_INTEGER) ?? idIn
    const was = adding.get(key)
    if (was) return was
    const p = add(idIn).finally(() => adding.delete(key))
    adding.set(key, p)
    return p
  })
  async function add(idIn: unknown) {
    const row = await ctx.resolveRow(idIn)
    if (!row) return { ok: false as const, reason: 'not-found', message: 'No such title' }
    const movie = row.media_type === 'movie', svc = movie || row.format === 'MOVIE' ? 'radarr' : 'sonarr', c = loadConfig()[svc], name = svc === 'radarr' ? 'Radarr' : 'Sonarr'
    if (!loadConfig().sonarr && !loadConfig().radarr) return { ok: true as const, server: false, message: 'Added to My List. (Set up your home server in Settings → Home server and adding to My List also downloads it.)' }
    if (!c) return { ok: true as const, server: false, message: `Added to My List (${name} is not set up, so it is not downloaded)` }
    if (!movie && row.format === 'MOVIE') return { ok: true as const, server: false, message: `Added to My List — ${ctx.ANIME_MOVIE}` }
    const root = rootFor(c, row)
    if (!root || !c.profile) return { ok: true as const, server: false, message: `Added to My List. Pick a folder and a quality for ${name} in Settings → Home server to have it downloaded.` }
    try {
      if (movie) {
        const mine = loadFollowed().includes(row.id) || loadStopping().includes(row.id)
        saveStopping(loadStopping().filter(n => n !== row.id))
        const have = await findMovie(row.tmdb_id)
        if (have) {
          // Already wanted on the server before (not by My List): left alone, and removing it later leaves it alone too.
          // Still on from My List (its stop had not gone through yet): followed again.
          if (have.info.monitored) {
            if (mine) saveFollowed([...loadFollowed(), row.id])
            return { ok: true as const, server: true, message: `Added to My List — it is already on ${name}'s list` }
          }
          saveFollowed([...loadFollowed(), row.id])
          // Switched off before (removed from My List): on again, as it is, and searched for unless its file is there.
          try {
            await api.arr('radarr', `/api/v3/movie/${have.info.id}`, { method: 'PUT', body: { ...have.raw, monitored: true } })
            if (!have.info.hasFile) await api.arr('radarr', '/api/v3/command', { body: { name: 'MoviesSearch', movieIds: [have.info.id] } })
          } finally { api.clear('radarr') }
          return { ok: true as const, server: true, message: have.info.hasFile ? `Added to My List — it is on your server` : `Added to My List — ${name} is looking for it again` }
        }
        const title = (await api.addMovie(row.tmdb_id, { root, profile: c.profile })).title
        saveFollowed([...loadFollowed(), row.id])
        const unreleased = row.airing_status === 'NOT_YET_RELEASED'
        recordRequest({ service: 'radarr', ref: row.tmdb_id, animeId: row.id, title, at: new Date(now()).toISOString(), via: unreleased ? 'upcoming' : 'get' })
        return { ok: true as const, server: true, message: unreleased ? `Added to My List — ${name} downloads it when it is out, and you get a notification` : `Added to My List — ${name} is getting it now` }
      }
      const anime = row.media_type !== 'tv'
      const { tvdb } = await tvdbFor(row, src)
      if (!tvdb) throw new ServerError('not-found', ctx.unmatched(row).note!)
      const had = await findSeries(tvdb)
      // Monitored on Sonarr already, and not by My List: removing it from My List later leaves it as it is.
      if (!loadFollowed().includes(row.id) && !loadStopping().includes(row.id))
        saveIds(ADOPTED, had?.raw.monitored ? [...loadAdopted(), row.id] : loadAdopted().filter(n => n !== row.id))
      let title = had?.info.title
      if (!had) {
        title = (await api.addSeries(await api.lookupSeries(tvdb), { anime, root, profile: c.profile, seasons: [], future: false, none: true })).title
        recordRequest({ service: 'sonarr', ref: tvdb, animeId: row.id, title, at: new Date(now()).toISOString(), via: 'get' })
      } else if (!had.raw.monitored) {
        // Switched off before (removed from My List): on again; its episodes stay as they are, only the next ones are monitored.
        await api.arr('sonarr', `/api/v3/series/${had.info.id}`, { method: 'PUT', body: { ...had.raw, monitored: true } }).finally(() => api.clear('sonarr'))
      }
      saveFollowed([...loadFollowed(), row.id])
      saveStopping(loadStopping().filter(n => n !== row.id))
      // Right after an add Sonarr is still reading the episode list from TheTVDB: asked again a little later.
      const step = await roll(row.id).catch(() => null)
      if (!step?.window.length) for (const ms of [20_000, 90_000]) soon(() => roll(row.id).catch(() => null), ms)
      const what = step?.window.length ? step.window.map(label).join(' and ') : 'the next 2 episodes you have not watched'
      return { ok: true as const, server: true, message: `Added to My List — ${name} is getting ${what}${step?.window.length ? ' now' : ' in a moment'}; the next ones follow as you watch` }
    } catch (e) {
      const f = fail(e)
      return { ...f, message: `Added to My List, but ${name} did not take it: ${f.message}` }
    }
  }

  // Removed from My List: nothing more is downloaded for it. Returns whether the server has it (the renderer then asks:
  // keep what is downloaded, or delete it). Another entry of My List that is the same series keeps it going.
  deps.handle('list:remove', async (_e, idIn: unknown) => {
    const id = int(idIn, 1, Number.MAX_SAFE_INTEGER)
    if (!id) return { ok: false as const, reason: 'not-found', message: 'No such title' }
    // Only what My List asked the server for is stopped: a title on the server from before (or asked for by Get this) is
    // left as it is — removing an old library entry never switches off the owner's downloads.
    if (!loadFollowed().includes(id) && !loadStopping().includes(id)) return { ok: true as const, onServer: false, message: 'Removed from My List' }
    saveFollowed(loadFollowed().filter(n => n !== id))
    savePos(id, null)
    if (loadAdopted().includes(id)) {
      saveIds(ADOPTED, loadAdopted().filter(n => n !== id))
      return { ok: true as const, onServer: false, message: 'Removed from My List — it was on your server before, so it is left as it is' }
    }
    saveStopping([...loadStopping(), id])
    return stop(id)
  })

  /**
   * Tell the server to stop getting a title (removed from My List). Done (or nothing to do: no server, not on it) → it
   * leaves the "stopping" list; the server not answering → it stays there and rollAll tries again.
   */
  async function stop(id: number) {
    const done = <T>(r: T): T => { saveStopping(loadStopping().filter(n => n !== id)); return r }
    if (LISTED.includes(getEntryRow(id)?.my_status) && loadFollowed().includes(id)) return done({ ok: true as const, onServer: false, message: 'In My List again' })
    const row = await ctx.resolveRow(id).catch(() => ctx.rowOf(id)) // the same anime-movie → TMDB → Radarr reading as list:add
    const movie = row?.media_type === 'movie', svc = movie ? 'radarr' : 'sonarr', name = movie ? 'Radarr' : 'Sonarr'
    if (!row || !loadConfig()[svc] || (!movie && row.format === 'MOVIE')) return done({ ok: true as const, onServer: false, message: 'Removed from My List' })
    try {
      if (movie) {
        const m = await findMovie(row.tmdb_id)
        if (!m) return done({ ok: true as const, onServer: false, message: 'Removed from My List' })
        if (m.info.monitored) await api.arr('radarr', `/api/v3/movie/${m.info.id}`, { method: 'PUT', body: { ...m.raw, monitored: false } }).finally(() => api.clear('radarr'))
        return done({ ok: true as const, onServer: true, service: svc, message: `Removed from My List — ${name} no longer looks for it` })
      }
      const { tvdb } = await tvdbFor(row, src)
      const s = tvdb ? await findSeries(tvdb) : null
      if (!s) return done({ ok: true as const, onServer: false, message: 'Removed from My List' })
      // ponytail: "the same series" is the TheTVDB id saved on the rows; one not matched yet does not count.
      const mates = getServerRows(loadFollowed()).filter(r => r.tvdb_id === tvdb && LISTED.includes(getEntryRow(r.id)?.my_status))
      if (mates.length) return done({ ok: true as const, onServer: true, service: svc, message: `Removed from My List — ${name} keeps getting the series for another entry of your list that is the same series` })
      const eps = mapListEpisodes(await api.arr('sonarr', '/api/v3/episode', { query: { seriesId: s.info.id } }))
      const off = eps.filter(e => e.monitored && !e.hasFile).map(e => e.id)
      try {
        if (off.length) await api.arr('sonarr', '/api/v3/episode/monitor', { method: 'PUT', body: { episodeIds: off, monitored: false }, empty: true })
        // The series too: episodes that come out later are not monitored either.
        if (s.raw.monitored) await api.arr('sonarr', `/api/v3/series/${s.info.id}`, { method: 'PUT', body: { ...s.raw, monitored: false } })
      } finally { api.clear('sonarr'); notify() }
      return done({ ok: true as const, onServer: true, service: svc, message: `Removed from My List — ${name} no longer downloads it` })
    } catch (e) {
      const f = fail(e)
      return { ...f, onServer: true, service: svc, message: `Removed from My List, but ${name} could not be told to stop yet (${f.message}) — Home Media keeps trying` }
    }
  }

  return { roll, rollAll }
}

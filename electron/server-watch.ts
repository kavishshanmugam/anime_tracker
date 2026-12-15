// What was asked of the home server, and telling the user when it is ready to watch.
//
// Every "Get this" (and "Get it when it's out", and an automatic pick) is remembered here (app_state): the service, the
// title's id there (TMDB for Radarr, TheTVDB for Sonarr), the library row and how it was asked for. While the app runs,
// Radarr's and Sonarr's import history is read every few minutes since the last read (so a start also catches up on
// what was imported while the app was closed); an import of a remembered title gives one Windows notification, once
// (the history record ids told about are kept). The same history gives the Server page its "Ready to watch" list.
// Parts: storage · mapping (pure, tested) · IPC + the timer.
import { Notification } from 'electron'
import { findTmdbRow, findTvdbRow, getAppState, setAppState } from './database'
import { loadConfig, type ServerContext } from './home-server'

const TRACKED = 'server_requests', REJECTED = 'picks_rejected', NOTIFIED = 'server_notified', CURSOR = 'server_import_cursor', NOTIFY = 'server_notify'
export const TRACKED_MAX = 300, NOTIFIED_MAX = 2000
const DAY = 86_400_000

const int = (v: unknown, min = 1, max = 2_000_000_000): number | null => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
const text = (v: unknown, max: number): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const iso = (v: unknown): string | null => typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null
const parse = (key: string): unknown => { try { return JSON.parse(getAppState(key) ?? 'null') } catch { return null } }

// ---------------------------------------------------------------- storage

export type Via = 'get' | 'upcoming' | 'pick'
/** One request made from Home Media. `ref`: TMDB id (Radarr) or TheTVDB id (Sonarr). */
export interface Tracked { service: 'sonarr' | 'radarr'; ref: number; animeId: number; title: string; at: string; via: Via }

export function checkTracked(v: unknown): Tracked[] {
  return (Array.isArray(v) ? v.slice(0, TRACKED_MAX) : []).flatMap((t: any): Tracked[] => {
    const service = t?.service === 'sonarr' || t?.service === 'radarr' ? t.service : null
    const ref = int(t?.ref), animeId = int(t?.animeId, 1, Number.MAX_SAFE_INTEGER), title = text(t?.title, 300), at = iso(t?.at)
    const via: Via = t?.via === 'upcoming' || t?.via === 'pick' ? t.via : 'get'
    return service && ref && animeId && title && at ? [{ service, ref, animeId, title, at, via }] : []
  })
}
export const loadTracked = (): Tracked[] => checkTracked(parse(TRACKED))
/** Remember a request (newest first; one per title: asking again replaces the older one). */
export function recordRequest(t: Tracked) {
  setAppState(TRACKED, JSON.stringify([t, ...loadTracked().filter(x => x.service !== t.service || x.ref !== t.ref)].slice(0, TRACKED_MAX)))
}
/** TMDB ids of movies the user said "Not interested" to (automatic picks never ask for them again). */
export const loadRejected = (): number[] => { const v = parse(REJECTED); return (Array.isArray(v) ? v : []).filter((n): n is number => !!int(n)).slice(0, 5000) }
export const notifyOn = () => getAppState(NOTIFY) !== 'off'

// ---------------------------------------------------------------- mapping (pure)

/** One import of a file into the library (Radarr / Sonarr history, event "downloadFolderImported"). */
export interface ImportEvent {
  /** `service:history record id`: what "told already" is remembered by. */
  key: string
  service: 'sonarr' | 'radarr'
  /** TMDB id (Radarr) / TheTVDB id (Sonarr). */
  ref: number
  /** The series' TMDB id when Sonarr knows it (v4), the movie's for Radarr. */
  tmdbId: number | null
  title: string
  season: number | null
  episode: number | null
  at: string
  poster: string | null
}

const POSTER_HOSTS = /^https:\/\/(image\.tmdb\.org|artworks\.thetvdb\.com|thetvdb\.com|www\.thetvdb\.com)\//
/** GET /api/v3/history/since (a plain list of HistoryResource) → the imports in it. Anything else in it is left out. */
export function mapImports(raw: unknown, service: 'sonarr' | 'radarr'): ImportEvent[] {
  return (Array.isArray(raw) ? raw.slice(0, 5000) : []).flatMap((r: any): ImportEvent[] => {
    const id = int(r?.id), at = iso(r?.date)
    if (!id || !at || (r.eventType !== 'downloadFolderImported' && r.eventType !== 3)) return []
    const m = service === 'radarr' ? r.movie : r.series
    const ref = int(service === 'radarr' ? m?.tmdbId : m?.tvdbId), title = text(m?.title, 300)
    if (!ref || !title) return []
    const poster = (Array.isArray(m.images) ? m.images.slice(0, 20) : []).map((i: any) => i?.coverType === 'poster' ? text(i.remoteUrl, 500) : null).find((u: string | null) => !!u && POSTER_HOSTS.test(u)) ?? null
    return [{
      key: `${service}:${id}`, service, ref, tmdbId: int(m.tmdbId), title,
      season: service === 'sonarr' ? int(r.episode?.seasonNumber, 0, 10_000) : null, episode: service === 'sonarr' ? int(r.episode?.episodeNumber, 0, 100_000) : null,
      at, poster,
    }]
  })
}

const sxe = (s: number, e: number) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`

/** Imports per title, newest first: "Ready to watch". `episodes`: how many files arrived; `detail`: the newest episode. */
export function groupRecent(events: ImportEvent[], limit = 40) {
  const by = new Map<string, ImportEvent[]>()
  for (const e of events) by.set(`${e.service}:${e.ref}`, [...(by.get(`${e.service}:${e.ref}`) ?? []), e])
  return [...by.values()].map(list => {
    const sorted = [...list].sort((a, b) => b.at.localeCompare(a.at)), last = sorted[0]
    return { service: last.service, ref: last.ref, tmdbId: last.tmdbId, title: last.title, at: last.at, poster: last.poster, episodes: list.length,
      detail: last.season !== null && last.episode !== null ? sxe(last.season, last.episode) : null, season: last.season }
  }).sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
}

export interface ReadyNote { service: 'sonarr' | 'radarr'; ref: number; animeId: number; title: string; body: string }
/**
 * Which imports to tell about: those of a remembered request that were not told before, one note per title. An import
 * from before the request (ten minutes of leeway) is old news, never told.
 * Returns the notes and every event key now told (to remember).
 */
export function readyNotes(events: ImportEvent[], tracked: Tracked[], told: Set<string>): { notes: ReadyNote[]; keys: string[] } {
  const fresh = events.filter(e => !told.has(e.key))
  const notes: ReadyNote[] = [], keys: string[] = []
  for (const t of tracked) {
    const from = Date.parse(t.at) - 10 * 60_000
    const mine = fresh.filter(e => e.service === t.service && e.ref === t.ref && Date.parse(e.at) >= from).sort((a, b) => a.at.localeCompare(b.at))
    if (!mine.length) continue
    keys.push(...mine.map(e => e.key))
    const last = mine[mine.length - 1]
    const body = t.service === 'radarr' ? `${t.title} is on your home server — ready to watch`
      : mine.length === 1 && last.season !== null && last.episode !== null ? `${t.title} ${sxe(last.season, last.episode)} is ready to watch`
      : `${t.title}: ${mine.length} new episodes are ready to watch`
    notes.push({ service: t.service, ref: t.ref, animeId: t.animeId, title: 'Ready to watch', body })
  }
  return { notes, keys }
}

// ---------------------------------------------------------------- IPC + timer

export function registerWatchHandlers(ctx: ServerContext, deps: {
  handle: (channel: string, fn: (...args: any[]) => any) => void
  /** Show the title page of a library row (a click on a notification). */
  open: (animeId: number) => void
  notify?: (note: ReadyNote, onClick: () => void) => void
  now?: () => number
}) {
  const { api, fail } = ctx
  const now = deps.now ?? Date.now
  const ready = () => { const c = loadConfig(); return (['radarr', 'sonarr'] as const).filter(s => !!c[s]) }
  const imports = async (svc: 'sonarr' | 'radarr', since: number) => mapImports(await api.arr(svc, '/api/v3/history/since', {
    query: { date: new Date(since).toISOString(), eventType: 3, ...(svc === 'radarr' ? { includeMovie: true } : { includeSeries: true, includeEpisode: true }) },
  }), svc)
  const show = deps.notify ?? ((note, onClick) => {
    if (!Notification.isSupported()) return
    const n = new Notification({ title: note.title, body: note.body })
    n.on('click', onClick)
    n.show()
  })

  let checking = false
  /** One check: new imports of requested titles since the last completed check → notifications. A service that does not answer: nothing is advanced, asked again next time. */
  async function checkReady(): Promise<ReadyNote[]> {
    if (checking || !notifyOn()) return []
    const tracked = loadTracked(), svcs = ready().filter(s => tracked.some(t => t.service === s))
    if (!svcs.length) return []
    checking = true
    try {
      const started = now()
      const saved = Number(getAppState(CURSOR))
      // First check ever: from the oldest request (at most a week back), so nothing imported before Home Media asked is told.
      const since = Number.isFinite(saved) && saved > 0 ? saved : Math.max(started - 7 * DAY, Math.min(...tracked.map(t => Date.parse(t.at))))
      const events = (await Promise.all(svcs.map(s => imports(s, since - 10 * 60_000)))).flat() // ten minutes of overlap: the keys stop repeats
      const told = new Set<string>(Array.isArray(parse(NOTIFIED)) ? (parse(NOTIFIED) as unknown[]).filter((k): k is string => typeof k === 'string') : [])
      const { notes, keys } = readyNotes(events, tracked, told)
      if (keys.length) setAppState(NOTIFIED, JSON.stringify([...keys, ...told].slice(0, NOTIFIED_MAX)))
      setAppState(CURSOR, String(started))
      for (const note of notes) show(note, () => deps.open(note.animeId))
      if (notes.length) api.clear('jellyfin') // a new file: "is it in Jellyfin" is asked again
      return notes
    } catch { return [] } finally { checking = false }
  }

  // "Ready to watch": everything imported in the last two weeks, with the library row it is (0 = none saved).
  deps.handle('server:recent', async () => {
    const svcs = ready()
    if (!svcs.length) return { ok: true as const, configured: false, items: [] }
    try {
      const events = (await Promise.all(svcs.map(s => api.cached(`${s}:recent`, 60_000, () => imports(s, now() - 14 * DAY))))).flat()
      const items = groupRecent(events).map(g => {
        const row = g.service === 'radarr' ? findTmdbRow('movie', g.ref) : findTvdbRow(g.ref, g.season) ?? (g.tmdbId ? findTmdbRow('tv', g.tmdbId) : null)
        return { ...g, animeId: row?.id ?? 0, mediaType: g.service === 'radarr' ? 'movie' : row?.media_type ?? 'tv', cover: row?.cover_url ?? g.poster }
      })
      return { ok: true as const, configured: true, items }
    } catch (e) { return fail(e) }
  })
  deps.handle('server:tracked', () => ({ requests: loadTracked(), rejected: loadRejected(), notify: notifyOn() }))
  // Forget a request (it is no longer listed or told about); `notInterested`: an automatic pick is never asked for again.
  deps.handle('server:dismiss', (_e, service: unknown, ref: unknown, notInterested: unknown) => {
    const id = int(ref)
    if (!id || (service !== 'sonarr' && service !== 'radarr')) return false
    setAppState(TRACKED, JSON.stringify(loadTracked().filter(t => t.service !== service || t.ref !== id)))
    if (notInterested === true && service === 'radarr') setAppState(REJECTED, JSON.stringify([id, ...loadRejected().filter(n => n !== id)].slice(0, 5000)))
    return true
  })
  deps.handle('server:setNotify', (_e, on: unknown) => {
    // Switched back on: told from now on, not about everything that arrived while it was off.
    if (on !== false && !notifyOn()) setAppState(CURSOR, String(now()))
    setAppState(NOTIFY, on === false ? 'off' : 'on')
    return notifyOn()
  })

  return { checkReady }
}

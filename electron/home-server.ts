// Home server: Sonarr (TV + anime), Radarr (movies) and Jellyfin running on the user's own network.
// Home Media shows what the server has, what is downloading, and can ask Sonarr / Radarr to add a title. Playing files
// through Jellyfin is in electron/jellyfin-play.ts; this module checks the Jellyfin connection and lists its libraries.
//
// Everything runs in the main process. API keys are stored encrypted (safeStorage, like the TMDB key) and never go to
// the renderer; they are sent only as a request header, only to the address the user saved, and that address is
// checked again before every request. Nothing a server answers is trusted: size-capped, parsed, then every field is
// checked before use. Nothing here runs until a server has been set up in Settings.
//
// Parts: address check (pure) · mapping of answers (pure) · a client that takes its fetch as a parameter (tests stub
// it) · matching a library row to a server title (TVDB / TMDB ids) · the IPC handlers.
import { ipcMain, net } from 'electron'
import { randomUUID } from 'node:crypto'
import { dec, enc } from './accounts'
import { DEVICE_STATE, SERVER_STATE, getAnimeRow, getAppState, getServerRows, setAppState, setTvdbId } from './database'
import { absoluteOf, flattenSeasons, loadSeasons, type Tmdb } from './tmdb'
import { recordRequest } from './server-watch'

export type Service = 'sonarr' | 'radarr' | 'jellyfin'
const SERVICES: Service[] = ['sonarr', 'radarr', 'jellyfin']
const NAME: Record<Service, string> = { sonarr: 'Sonarr', radarr: 'Radarr', jellyfin: 'Jellyfin' }

const text = (v: unknown, max: number): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const int = (v: unknown, min: number, max: number): number | null => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
const num = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const MAX_ID = 2_000_000_000

// ---------------------------------------------------------------- address

export type AddressCheck = { ok: true; url: string } | { ok: false; message: string }

/** localhost, a private-network IPv4 address, a single-label name ("nas") or a .local name. */
function isHomeHost(host: string): boolean {
  if (host === 'localhost' || host === '[::1]') return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (m) {
    const a = Number(m[1]), b = Number(m[2])
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
  }
  if (host.startsWith('[')) return false // any other IPv6 address: only with the "outside my home network" switch
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(host) || /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+local$/.test(host)
}

/**
 * Is this an address Home Media may send an API key to? http / https only, no user name or password, no query; the host
 * must be on the home network unless `outside` is on. Returns the address in the form requests are built from
 * (scheme, host, port and an optional URL base such as /sonarr).
 * The host is judged as the URL parser reads it, so 192.168.1.5.evil.com, 192.168.1.5@evil.com and http://0x7f.1 are
 * seen for what they are.
 * ponytail: a name is not resolved first, so a .local / single-label name pointing at a public address passes; resolve and re-check if that matters.
 */
export function checkAddress(input: unknown, outside = false): AddressCheck {
  const bad = (message: string): AddressCheck => ({ ok: false, message })
  if (typeof input !== 'string' || !input.trim()) return bad('Enter the server address, for example http://192.168.1.50:8989')
  const raw = input.trim()
  if (raw.length > 300 || /[\s\\\u0000-\u001f]/.test(raw)) return bad('That is not a valid address')
  if (!/^https?:\/\//i.test(raw)) return bad('The address must start with http:// or https://')
  if (raw.includes('@')) return bad('Leave user names and passwords out of the address')
  let u: URL
  try { u = new URL(raw) } catch { return bad('That is not a valid address') }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) return bad('That is not a valid address')
  if (u.search || u.hash) return bad('Leave out everything from ? or # on')
  const host = u.hostname.toLowerCase().replace(/\.$/, '')
  if (!host) return bad('That is not a valid address')
  if (!isHomeHost(host)) {
    if (!outside) return bad('That address is not on your home network. If the server really is somewhere else, switch on "This server is outside my home network".')
    // Over the internet the key would travel readable by anyone on the way.
    if (u.protocol !== 'https:') return bad('A server outside your home network must be reached over https:// — the API key would otherwise travel unprotected')
  }
  const base = u.pathname.replace(/\/+$/, '')
  if (!/^[/A-Za-z0-9._~-]*$/.test(base)) return bad('That is not a valid address')
  return { ok: true, url: `${u.protocol}//${u.host}${base}` }
}

// ---------------------------------------------------------------- mapping (server json → checked values)

/** `size`: bytes of its files on disk (0 when the server does not say). */
export interface SeasonInfo { season: number; monitored: boolean; have: number; total: number; size: number }
export interface SeriesInfo { id: number; tvdbId: number; title: string; monitored: boolean; seasons: SeasonInfo[] }
export interface MovieInfo { id: number; tmdbId: number; title: string; monitored: boolean; hasFile: boolean; size: number }
export interface EpisodeInfo { season: number; episode: number; hasFile: boolean }
export interface QueueItem {
  service: 'sonarr' | 'radarr'
  id: number
  /** The Sonarr series id / Radarr movie id this download belongs to. */
  refId: number | null
  season: number | null
  title: string
  /** "S02E05 · Episode name" for a show. */
  detail: string | null
  /** 0–100. */
  percent: number
  /** Bytes in all / still to come (0 when the server does not say). */
  size: number
  sizeleft: number
  /** "00:12:34" or "1.02:03:04" as the server gives it. */
  timeleft: string | null
  status: string
  /** The server marks this download with a warning or an error. */
  warning: boolean
  message: string | null
}

const list = (v: unknown, max: number): any[] => Array.isArray(v) ? v.slice(0, max) : []
const sxe = (s: number, e: number) => `S${String(s).padStart(2, '0')}E${String(e).padStart(2, '0')}`

/** One entry of Sonarr's GET /api/v3/series. Episode counts are per season: files on disk / episodes TVDB lists. */
export function mapSeries(raw: any): SeriesInfo | null {
  const id = int(raw?.id, 1, MAX_ID), tvdbId = int(raw?.tvdbId, 1, MAX_ID), title = text(raw?.title, 300)
  if (!id || !tvdbId || !title) return null
  const seen = new Set<number>(), seasons: SeasonInfo[] = []
  for (const s of list(raw.seasons, 500)) {
    const season = int(s?.seasonNumber, 0, 10_000)
    if (season === null || seen.has(season)) continue
    seen.add(season)
    const have = int(s.statistics?.episodeFileCount, 0, 100_000) ?? 0
    seasons.push({ season, monitored: s.monitored === true, have, total: Math.max(have, int(s.statistics?.totalEpisodeCount, 0, 100_000) ?? 0), size: num(s.statistics?.sizeOnDisk) ?? 0 })
  }
  return { id, tvdbId, title, monitored: raw.monitored === true, seasons: seasons.sort((a, b) => a.season - b.season) }
}

/** One entry of Radarr's GET /api/v3/movie. */
export function mapMovieItem(raw: any): MovieInfo | null {
  const id = int(raw?.id, 1, MAX_ID), tmdbId = int(raw?.tmdbId, 1, MAX_ID), title = text(raw?.title, 300)
  return id && tmdbId && title ? { id, tmdbId, title, monitored: raw.monitored === true, hasFile: raw.hasFile === true, size: num(raw.sizeOnDisk) ?? 0 } : null
}

/** One season to choose from when a series is asked for (or more of it). `episodes` null = the server does not say. */
export interface SeasonChoice { season: number; episodes: number | null; ticked: boolean }
/**
 * The seasons of a Sonarr series (its lookup answer, or the series itself) and which are ticked to begin with:
 * a TV show → every regular season; an anime entry → only the season that entry is (`entrySeason`, its saved TVDB
 * season), since the other seasons are other entries of the list; an anime whose season is not known → none, the user
 * picks. A TV show's specials (season 0) are not ticked; an anime entry that IS the specials season has it ticked.
 */
export function seasonChoices(rawSeasons: unknown, anime: boolean, entrySeason: number | null | undefined): SeasonChoice[] {
  const seen = new Set<number>(), out: SeasonChoice[] = []
  for (const s of list(rawSeasons, 500)) {
    const season = int(s?.seasonNumber, 0, 10_000)
    if (season === null || seen.has(season)) continue
    seen.add(season)
    out.push({ season, episodes: int(s.statistics?.totalEpisodeCount, 1, 100_000), ticked: anime ? season === entrySeason : season > 0 })
  }
  return out.sort((a, b) => a.season - b.season)
}

/** Sonarr's GET /api/v3/episode?seriesId= → season / episode number and whether its file is on disk. */
export function mapEpisodes(raw: unknown): EpisodeInfo[] {
  return list(raw, 20_000).flatMap((e): EpisodeInfo[] => {
    const season = int(e?.seasonNumber, 0, 10_000), episode = int(e?.episodeNumber, 0, 100_000)
    return season === null || episode === null ? [] : [{ season, episode, hasFile: e.hasFile === true }]
  })
}

/** Free space counts as low under this many bytes, or under this share of the disk when its size is known. Only ever a warning. */
export const LOW_SPACE = { bytes: 20 * 1024 ** 3, share: 0.1 }
export const spaceLow = (free: number | null, total: number | null): boolean => free !== null && (free < LOW_SPACE.bytes || (!!total && free / total < LOW_SPACE.share))
/** A root folder and the room on its disk. null = the server does not say. */
export interface FolderSpace { path: string; accessible: boolean; free: number | null; total: number | null; low: boolean }
/**
 * GET /api/v3/rootfolder (+ GET /api/v3/diskspace) → the root folders with free and total space. Free space is the root
 * folder's own `freeSpace`; the total is its `totalSpace` where the server gives one (Sonarr), else that of the disk
 * the folder is on: the diskspace entry whose path is the longest beginning of the folder's path (Radarr).
 */
export function mapSpace(roots: unknown, disks: unknown): FolderSpace[] {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '')
  const mounts = list(disks, 200).flatMap(d => { const path = text(d?.path, 500); return path ? [{ path: norm(path), free: num(d.freeSpace), total: num(d.totalSpace) }] : [] })
    .sort((a, b) => b.path.length - a.path.length)
  return list(roots, 100).flatMap((r): FolderSpace[] => {
    const path = text(r?.path, 500)
    if (!path) return []
    const at = norm(path), disk = mounts.find(m => at === m.path || at.startsWith(`${m.path}/`))
    const free = num(r.freeSpace) ?? disk?.free ?? null, size = num(r.totalSpace) || disk?.total || null
    const total = size !== null && free !== null && size >= free ? size : null // a total smaller than what is free is not believed
    return [{ path, accessible: r.accessible !== false, free, total, low: spaceLow(free, total) }]
  })
}

const QUEUE_STATES = ['downloading', 'importBlocked', 'importPending', 'importing', 'imported', 'failedPending', 'failed', 'ignored']
const QUEUE_STATUS = ['queued', 'paused', 'downloading', 'completed', 'failed', 'warning', 'delay', 'downloadClientUnavailable', 'fallback']

/** GET /api/v3/queue (a page object with `records`) → the downloads in it. */
export function mapQueue(raw: any, service: 'sonarr' | 'radarr'): QueueItem[] {
  return list(raw?.records, 500).flatMap((r): QueueItem[] => {
    const id = int(r?.id, 1, MAX_ID)
    if (!id) return []
    const size = num(r.size) ?? 0, left = num(r.sizeleft) ?? 0
    const season = int(r.episode?.seasonNumber, 0, 10_000) ?? int(r.seasonNumber, 0, 10_000), ep = int(r.episode?.episodeNumber, 0, 100_000)
    const first = list(r.statusMessages, 5).map(m => [text(m?.title, 200), ...list(m?.messages, 3).map(x => text(x, 300))].filter(Boolean).join(': ')).find(Boolean)
    // What the download is doing: Sonarr / Radarr's own tracking state once it has one, the download client's state before that.
    const state = QUEUE_STATES.includes(r.trackedDownloadState) ? r.trackedDownloadState : null
    const status = QUEUE_STATUS.includes(r.status) ? r.status : null
    return [{
      service, id, season,
      refId: int(service === 'sonarr' ? r.seriesId : r.movieId, 1, MAX_ID),
      title: text(service === 'sonarr' ? r.series?.title : r.movie?.title, 300) ?? text(r.title, 300) ?? 'Unknown title',
      detail: service === 'sonarr' && season !== null && ep !== null ? [sxe(season, ep), text(r.episode?.title, 200)].filter(Boolean).join(' · ') : null,
      percent: size > 0 ? Math.max(0, Math.min(100, Math.round((size - left) / size * 100))) : 0,
      size, sizeleft: Math.min(left, size),
      timeleft: typeof r.timeleft === 'string' && /^(\d{1,4}\.)?\d{1,2}:\d\d:\d\d$/.test(r.timeleft) ? r.timeleft : null,
      status: state && state !== 'downloading' ? state : status ?? state ?? 'unknown',
      warning: r.trackedDownloadStatus === 'warning' || r.trackedDownloadStatus === 'error',
      message: text(r.errorMessage, 300) ?? first ?? null,
    }]
  })
}

/** What Home Media shows for one title. Mirrored in src/types (ServerStatus). */
export interface TitleStatus {
  service: 'sonarr' | 'radarr'
  /** off = that service is not set up · unmatched = no id to look the title up by · absent = not on the server. */
  state: 'off' | 'unmatched' | 'absent' | 'present' | 'error'
  /** Why it is unmatched / what went wrong. */
  note?: string
  monitored?: boolean
  /** Episodes with a file / episodes listed (a movie: 0 or 1 of 1). */
  have?: number
  total?: number
  /** What have / total count: the whole series, the seasons asked for (`seasons`), one TVDB season, exactly this entry's episodes, or a movie. */
  scope?: 'series' | 'seasons' | 'season' | 'entry' | 'movie'
  season?: number
  seasons?: number[]
  /** Percent done (by size) of what is being downloaded for it, waiting or paused included; null = nothing is. */
  downloading?: number | null
  /** The longest time left of those downloads, as Sonarr / Radarr send it ("1.02:03:04"); null = not told. */
  timeleft?: string | null
  /** A download of it is stuck: failed, could not be imported, or marked with a warning by the server. */
  attention?: boolean
  /** Home Media episode numbers whose file is on the server (title page only). */
  episodes?: number[]
}

const ACTIVE = ['downloading', 'queued', 'paused', 'delay']
const STUCK = ['importBlocked', 'failed', 'failedPending', 'warning', 'downloadClientUnavailable']
/** The title's part of the queue: downloads still on their way (finished, failed and ignored ones are not "downloading"), and whether one is stuck. */
/** "1.02:03:04" → seconds (0 = not a time). */
const seconds = (t: string | null) => { const m = t ? /^(?:(\d+)\.)?(\d+):(\d\d):(\d\d)$/.exec(t) : null; return m ? Number(m[1] ?? 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]) : 0 }
const queued = (queue: QueueItem[], refId: number, season: number | null): Pick<TitleStatus, 'downloading' | 'attention' | 'timeleft'> => {
  const mine = queue.filter(q => q.refId === refId && (season === null || q.season === null || q.season === season))
  const active = mine.filter(q => ACTIVE.includes(q.status)), size = active.reduce((n, q) => n + q.size, 0)
  const longest = active.reduce<string | null>((t, q) => seconds(q.timeleft) > seconds(t) ? q.timeleft : t, null)
  return {
    downloading: active.length ? size > 0 ? Math.round((size - active.reduce((n, q) => n + q.sizeleft, 0)) / size * 100) : 0 : null,
    ...(longest ? { timeleft: longest } : {}),
    ...(mine.some(q => q.warning || STUCK.includes(q.status)) ? { attention: true } : {}),
  }
}

/**
 * A series' status; with `season` (an anime entry that is one TVDB season) the counts are that season's. Otherwise the
 * seasons that were asked for are counted: those Sonarr watches for, and any other that has a file. When that is not
 * every regular season the scope is 'seasons' (with their numbers); when none is, every regular season is counted.
 * Specials are not counted in either.
 */
// `followed` (My List rolls it): its season flags are never set (episodes are monitored one by one), so the series' own flag says it.
export function seriesStatus(series: SeriesInfo | undefined, queue: QueueItem[], season: number | null = null, followed = false): TitleStatus {
  if (!series) return { service: 'sonarr', state: 'absent' }
  const one = season !== null ? series.seasons.find(s => s.season === season) : undefined
  const regular = series.seasons.filter(s => s.season > 0), wanted = regular.filter(s => s.monitored || s.have > 0)
  const part = !one && wanted.length > 0 && wanted.length < regular.length
  const counted = one ? [one] : part ? wanted : regular
  return {
    service: 'sonarr', state: 'present', monitored: one && !followed ? series.monitored && one.monitored : series.monitored,
    have: counted.reduce((n, s) => n + s.have, 0), total: counted.reduce((n, s) => n + s.total, 0),
    scope: one ? 'season' : part ? 'seasons' : 'series', ...(one ? { season: one.season } : {}), ...(part ? { seasons: wanted.map(s => s.season) } : {}),
    ...queued(queue, series.id, one ? one.season : null),
  }
}

/** My List's followed rows (electron/server-list.ts FOLLOW; read here directly, server-list imports this file). */
const followedIds = (): Set<number> => { try { const v = JSON.parse(getAppState('server_follow') ?? '[]'); return new Set(Array.isArray(v) ? v : []) } catch { return new Set() } }

export function movieStatus(movie: MovieInfo | undefined, queue: QueueItem[]): TitleStatus {
  if (!movie) return { service: 'radarr', state: 'absent' }
  return { service: 'radarr', state: 'present', monitored: movie.monitored, have: movie.hasFile ? 1 : 0, total: 1, scope: 'movie', ...queued(queue, movie.id, null) }
}

/** Sonarr's episodes with a file → Home Media's episode numbers, through `numberOf` (null = Home Media has no such episode). */
export function ownedEpisodes(eps: EpisodeInfo[], numberOf: (season: number, episode: number) => number | null): number[] {
  const out = new Set<number>()
  for (const e of eps) { const n = e.hasFile ? numberOf(e.season, e.episode) : null; if (n) out.add(n) }
  return [...out].sort((a, b) => a - b)
}

/**
 * ani.zip's answer for one AniList entry → its TVDB series and where its episodes sit in it.
 * AniList lists each season of an anime as its own entry; TVDB (and so Sonarr) has one series with seasons. `season`
 * is set when every episode of the entry is in the same TVDB season; `eps` maps the entry's episode numbers to TVDB
 * season / episode numbers. No mapping → tvdb null: the title is shown as "not matched", nothing is guessed.
 */
export interface AnimeMap { tvdb: number | null; season: number | null; eps: Map<number, { season: number; episode: number }> }
export function mapAniZip(raw: any): AnimeMap {
  const eps = new Map<number, { season: number; episode: number }>()
  const entries = raw?.episodes && typeof raw.episodes === 'object' ? Object.entries<any>(raw.episodes).slice(0, 5000) : []
  for (const [key, e] of entries) {
    if (!/^\d{1,5}$/.test(key)) continue // specials ("S1"…)
    const season = int(e?.seasonNumber, 0, 10_000), episode = int(e?.episodeNumber, 0, 100_000)
    if (season !== null && episode !== null && Number(key) > 0) eps.set(Number(key), { season, episode })
  }
  const seasons = new Set([...eps.values()].map(e => e.season))
  return { tvdb: int(raw?.mappings?.thetvdb_id, 1, MAX_ID), season: seasons.size === 1 ? [...seasons][0] : null, eps }
}

// ---------------------------------------------------------------- client

export type ServerFailure = 'not-set' | 'unreachable' | 'bad-key' | 'not-app' | 'not-found' | 'rejected' | 'exists' | 'bad-response'
export class ServerError extends Error { constructor(public reason: ServerFailure, message: string) { super(message) } }

export interface ServiceConfig {
  url?: string
  key?: string
  outside?: boolean
  /** Root folder new titles go to (Sonarr: TV shows). */
  root?: string
  /** Sonarr only: root folder for anime. */
  rootAnime?: string
  /** Optional root folder for Tamil titles (original language 'ta'): Radarr's Tamil movies, Sonarr's Tamil TV shows. */
  rootTamil?: string
  profile?: number
  profileName?: string
  /** Jellyfin only: the user files are played as (an API key belongs to no user). */
  user?: string
}
export type ServerConfig = Partial<Record<Service, ServiceConfig>>

/**
 * The root folder a requested title goes to: an anime → the anime folder; a Tamil movie / TV show (TMDB original
 * language 'ta') → the Tamil folder; each falls back to the normal folder when not set. Mirrored in ServerBlock's
 * confirmation and used by server:plan, so what the user is told is where it goes.
 */
export function rootFor(c: Pick<ServiceConfig, 'root' | 'rootAnime' | 'rootTamil'>, row: { media_type?: string | null; original_language?: string | null }): string | undefined {
  if (row.media_type !== 'movie' && row.media_type !== 'tv') return c.rootAnime ?? c.root
  return (row.original_language === 'ta' ? c.rootTamil : undefined) ?? c.root
}

type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal; redirect: 'error' }) =>
  Promise<{ status: number; headers: { get(name: string): string | null }; body: { cancel?(): Promise<void>; getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } } | null }>

/** No answer is read past this (a big Sonarr library's series list is a few megabytes). */
export const MAX_BYTES = 32 * 1024 * 1024
export const KEY_OK = /^[A-Za-z0-9_-]{8,200}$/
/**
 * Jellyfin's Authorization header. Client / Device / DeviceId / Version are needed by its session calls (playback
 * reports, mark as played): with an API key they would otherwise fail on an empty value.
 */
export const jellyfinAuth = (key: string, device = deviceId()) => `MediaBrowser Client="Home Media", Device="Home Media", DeviceId="${device}", Version="1", Token="${key}"`
/**
 * This install's device id towards Jellyfin: random, made once and kept (app_state, left out of backups and imports),
 * so two PCs on one server are two devices and do not touch each other's session or conversions. Read back through a
 * strict pattern: whatever is stored, only a UUID ever reaches a header or an address.
 */
export function deviceId(): string {
  const saved = getAppState(DEVICE_STATE)
  if (saved && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(saved)) return saved
  const id = randomUUID()
  setAppState(DEVICE_STATE, id)
  return id
}
const TOO_LARGE = new Error('answer too large')
/** A response body as text, read in pieces and given up on (throws TOO_LARGE) past MAX_BYTES — by its declared length or while streaming. */
async function readCapped(res: Awaited<ReturnType<FetchLike>>): Promise<string> {
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw TOO_LARGE
  const reader = res.body?.getReader(), chunks: Uint8Array[] = []
  for (let size = 0; reader;) {
    const { done, value } = await reader.read()
    if (done || !value) break
    if ((size += value.byteLength) > MAX_BYTES) { reader.cancel().catch(() => {}); throw TOO_LARGE }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/** The messages of a refused request. Assumed shape (not in the OpenAPI document): a list of { propertyName, errorMessage, errorCode }, or { message }. */
export function validationMessage(body: unknown): { message: string | null; exists: boolean } {
  const items = (Array.isArray(body) ? body.slice(0, 5) : [body]).filter(x => x && typeof x === 'object') as any[]
  const lines = items.map(x => text(x.errorMessage, 200) ?? text(x.message, 200)).filter(Boolean)
  const exists = items.some(x => x.errorCode === 'SeriesExistsValidator' || x.errorCode === 'MovieExistsValidator' || /already been added/i.test(String(x.errorMessage ?? '')))
  return { message: lines.length ? lines.join(' · ') : null, exists }
}

export function createServers(deps: { fetch: FetchLike; config: () => ServerConfig; now?: () => number; timeoutMs?: number; /** This install's Jellyfin device id (tests pass their own). */ device?: () => string }) {
  const now = deps.now ?? Date.now
  const cache = new Map<string, { at: number; data: Promise<any> }>()
  /** A short memory of read requests: one answer serves the title page, My List and the downloads view. A failed request is not kept. */
  function cached<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
    const hit = cache.get(key)
    if (hit && now() - hit.at < ms) return hit.data
    const data = fn()
    cache.set(key, { at: now(), data })
    data.catch(() => { if (cache.get(key)?.data === data) cache.delete(key) })
    return data
  }

  /** `method`: PUT / DELETE (default: GET, or POST with a body) · `empty`: an answer without a body is fine (Jellyfin's 204s, a delete) · `raw`: the answer is text, returned as it is (subtitles). */
  async function call(svc: Service, path: string, opts: { query?: Record<string, string | number | boolean>; body?: unknown; method?: 'PUT' | 'DELETE'; empty?: boolean; raw?: boolean } = {}): Promise<any> {
    const c = deps.config()[svc], name = NAME[svc]
    if (!c?.url || !c.key) throw new ServerError('not-set', `${name} is not set up yet`)
    // Checked again on every request: the saved value is not trusted more than a typed one.
    const address = checkAddress(c.url, c.outside === true)
    if (!address.ok || !KEY_OK.test(c.key)) throw new ServerError('not-set', `${name}: the saved address or key is not valid — enter it again in Settings`)
    const key = c.key
    const url = new URL(address.url + path)
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, String(v))
    const headers: Record<string, string> = { Accept: opts.raw ? '*/*' : 'application/json', ...(svc === 'jellyfin' ? { Authorization: jellyfinAuth(key, deps.device?.()) } : { 'X-Api-Key': key }) }
    if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
    const unreachable = () => new ServerError('unreachable', `Could not reach ${name} at ${address.url} — is it running, and is the address right?`)
    let res: Awaited<ReturnType<FetchLike>>
    try {
      // redirect 'error': a redirect is never followed, so the key cannot be carried to another address.
      res = await deps.fetch(url.toString(), { method: opts.method ?? (opts.body === undefined ? 'GET' : 'POST'), headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), signal: AbortSignal.timeout((deps.timeoutMs ?? 10_000) * (opts.body === undefined && !opts.method ? 1 : 3)), redirect: 'error' }) // adding a title makes the server ask TheTVDB / TMDB itself, a delete removes files: three times the limit
    } catch { throw unreachable() } // the original error is not passed on (it can quote the request)
    const drop = () => { res.body?.cancel?.().catch(() => {}) } // an answer that will not be read is not left downloading
    if (res.status >= 300 && res.status < 400) { drop(); throw new ServerError('not-app', `${name} answered with a redirect — check the address (http or https, port, URL base)`) }
    if (res.status === 401 || res.status === 403) { drop(); throw new ServerError('bad-key', `${name} did not accept the API key`) }
    let body = ''
    try { body = await readCapped(res) } catch (e) { throw e === TOO_LARGE ? new ServerError('bad-response', `${name} sent an answer that is too large`) : unreachable() }
    // A server could echo the key back (an error text, a title, a path): it is masked here, in the one place every
    // answer passes, so nothing built from an answer can carry it to the renderer. A key is letters, digits, _ and -, so the JSON stays valid.
    body = body.split(key).join('***')
    let data: any = null
    try { data = JSON.parse(body) } catch { /* judged below */ }
    if (res.status === 400 || res.status === 409 || res.status === 422) {
      const v = validationMessage(data)
      throw new ServerError(v.exists ? 'exists' : 'rejected', (v.message ?? `${name} refused the request (HTTP ${res.status})`).slice(0, 400))
    }
    if (res.status === 404) throw new ServerError('not-found', `${name} has nothing at that address`)
    if (res.status < 200 || res.status >= 300) throw new ServerError('unreachable', `${name} answered with an error (HTTP ${res.status})`)
    if (opts.raw) return body
    if (opts.empty && !body.trim()) return {}
    if (data === null || typeof data !== 'object') throw new ServerError('not-app', `That address did not answer like ${name}`)
    return data
  }

  const rows = (data: any, name: string): any[] => { if (!Array.isArray(data)) throw new ServerError('bad-response', `${name} sent an answer Home Media does not understand`); return data }

  /** Is it there, is the key right, is it that app? → the app's name and version. */
  async function test(svc: Service): Promise<{ name: string; version: string }> {
    let info: any
    try { info = await call(svc, svc === 'jellyfin' ? '/System/Info' : '/api/v3/system/status') } catch (e) {
      throw e instanceof ServerError && e.reason === 'not-found' ? new ServerError('not-app', `That address did not answer like ${NAME[svc]}`) : e
    }
    const app = text(svc === 'jellyfin' ? info.ProductName : info.appName, 60), version = text(svc === 'jellyfin' ? info.Version : info.version, 40)
    // A name that is given must be the right one. Sonarr / Radarr without `appName` (assumed possible on an old v3
    // build) is accepted when the rest looks like their status answer; which of the two it is cannot be told then.
    const unnamed = svc !== 'jellyfin' && !app && typeof info.branch === 'string' && typeof info.startupPath === 'string'
    if (!version || !(unnamed || app?.toLowerCase().includes(svc))) throw new ServerError('not-app', `That address answered, but not as ${NAME[svc]}${app ? ` (it says it is ${app})` : ''}`)
    return { name: app ?? NAME[svc], version }
  }

  const fresh = (svc: Service, only = '') => { for (const k of [...cache.keys()]) if (k.startsWith(`${svc}:${only}`)) cache.delete(k) }
  /** The root folders and the room on their disks (remembered for half a minute). The disk list is only needed for totals: without it the folders still answer. */
  const space = (svc: 'sonarr' | 'radarr'): Promise<FolderSpace[]> => cached(`${svc}:space`, 30_000, async () => {
    const [roots, disks] = await Promise.all([call(svc, '/api/v3/rootfolder'), call(svc, '/api/v3/diskspace').catch(() => [])])
    return mapSpace(rows(roots, NAME[svc]), disks)
  })

  return {
    test,
    /**
     * Can this Sonarr add a series with only some seasons? Version 4 or newer (from its status answer, remembered for
     * ten minutes). A version that cannot be read counts as older: the whole series is added, as before.
     */
    seasonChoice: (): Promise<boolean> => cached('sonarr:v4', 600_000, async () => Number(/^(\d+)\./.exec((await test('sonarr')).version)?.[1]) >= 4),
    /** Root folders (with the room on their disks) and quality profiles to choose from. */
    options: async (svc: 'sonarr' | 'radarr') => {
      const [roots, profiles] = await Promise.all([space(svc), call(svc, '/api/v3/qualityprofile')])
      return {
        roots,
        profiles: rows(profiles, NAME[svc]).slice(0, 100).flatMap(p => { const id = int(p?.id, 1, MAX_ID), name = text(p?.name, 100); return id && name ? [{ id, name }] : [] }),
      }
    },
    space,
    /** Every series in Sonarr, by TVDB id. */
    series: () => cached('sonarr:series', 60_000, async () =>
      new Map(rows(await call('sonarr', '/api/v3/series'), 'Sonarr').slice(0, 50_000).map(mapSeries).filter((s): s is SeriesInfo => !!s).map(s => [s.tvdbId, s]))),
    /** Every movie in Radarr, by TMDB id. */
    movies: () => cached('radarr:movies', 60_000, async () =>
      new Map(rows(await call('radarr', '/api/v3/movie'), 'Radarr').slice(0, 100_000).map(mapMovieItem).filter((m): m is MovieInfo => !!m).map(m => [m.tmdbId, m]))),
    episodes: (seriesId: number) => cached(`sonarr:episodes:${seriesId}`, 30_000, async () => mapEpisodes(rows(await call('sonarr', '/api/v3/episode', { query: { seriesId } }), 'Sonarr'))),
    /** ponytail: the first 200 downloads only; page through `totalRecords` if a queue ever gets longer. */
    queue: (svc: 'sonarr' | 'radarr') => cached(`${svc}:queue`, 10_000, async () =>
      mapQueue(await call(svc, '/api/v3/queue', { query: { page: 1, pageSize: 200, ...(svc === 'sonarr' ? { includeSeries: true, includeEpisode: true } : { includeMovie: true }) } }), svc)),
    /**
     * The WHOLE queue, asked now, or an error: for deciding what may be deleted. A queue longer than one page (200) is
     * not known in full, and "not known" must never read as "not downloading".
     */
    queueAll: async (svc: 'sonarr' | 'radarr'): Promise<QueueItem[]> => {
      const raw = await call(svc, '/api/v3/queue', { query: { page: 1, pageSize: 200, ...(svc === 'sonarr' ? { includeSeries: true, includeEpisode: true } : { includeMovie: true }) } })
      if (!Array.isArray(raw?.records) || (int(raw.totalRecords, 0, 1e9) ?? 0) > raw.records.length || raw.records.length > 200) throw new ServerError('bad-response', `${NAME[svc]}'s download queue is too long to read in full`)
      return mapQueue(raw, svc)
    },
    /** Sonarr's own description of a TVDB series (never remembered): what an add sends back, and the seasons to choose from. `id` is set when it is already in Sonarr. */
    lookupSeries: async (tvdbId: number): Promise<any> => {
      const found = rows(await call('sonarr', '/api/v3/series/lookup', { query: { term: `tvdb:${tvdbId}` } }), 'Sonarr').find(s => s?.tvdbId === tvdbId)
      if (!found || !text(found.title, 300)) throw new ServerError('not-found', 'Sonarr could not find that series on TheTVDB')
      return found
    },
    /**
     * Add a series to Sonarr with only `seasons` watched for, and start a search for their episodes. Sonarr wants its
     * own lookup result back as the body, with where to put it filled in.
     * How only the chosen seasons are monitored (Sonarr source, EpisodeMonitoredService / RefreshEpisodeService):
     * `addOptions.monitor: 'skip'` leaves the `seasons[].monitored` flags of the body as they are (every other value
     * rewrites them), each episode is then monitored exactly when its season is, and `searchForMissingEpisodes`
     * searches the monitored episodes that have aired. `monitorNewItems` says whether a season that appears later is
     * monitored ('all') or not ('none'); episodes still to air in a chosen season arrive either way.
     * 'skip' and `monitorNewItems` are Sonarr v4: with `whole` (a v3 server, see seasonChoice) the series is added
     * the v3 way instead — every season, `monitor: 'all'` — and `seasons` / `future` are not used.
     * `none` (My List, electron/server-list.ts): nothing monitored and nothing searched for — `monitor: 'none'` (v3 and
     * v4) leaves every episode unmonitored; the episodes to get are then monitored one by one.
     */
    addSeries: async (found: any, o: { anime: boolean; root: string; profile: number; seasons: number[]; future: boolean; whole?: boolean; none?: boolean }) => {
      if (int(found.id, 1, MAX_ID)) throw new ServerError('exists', 'That series is already in Sonarr')
      const picked = new Set(o.seasons)
      // Whatever the answer (a slow add can run out of time and still have gone through), the remembered lists are dropped.
      const added = await call('sonarr', '/api/v3/series', { body: {
        ...found, qualityProfileId: o.profile, rootFolderPath: o.root, seriesType: o.anime ? 'anime' : 'standard', monitored: true, seasonFolder: true,
        languageProfileId: int(found.languageProfileId, 1, MAX_ID) ?? 1, // Sonarr v3 needs one; v4 ignores the field
        ...(o.none ? {
          seasons: list(found.seasons, 500).filter(s => int(s?.seasonNumber, 0, 10_000) !== null).map(s => ({ ...s, monitored: false })),
          monitorNewItems: 'none', addOptions: { monitor: 'none', searchForMissingEpisodes: false, searchForCutoffUnmetEpisodes: false },
        } : o.whole ? { addOptions: { monitor: 'all', searchForMissingEpisodes: true } } : {
          seasons: list(found.seasons, 500).filter(s => int(s?.seasonNumber, 0, 10_000) !== null).map(s => ({ ...s, monitored: picked.has(s.seasonNumber) })),
          monitorNewItems: o.future ? 'all' : 'none',
          addOptions: { monitor: 'skip', searchForMissingEpisodes: true, searchForCutoffUnmetEpisodes: false },
        }),
      } }).finally(() => fresh('sonarr'))
      return { title: text(added.title, 300) ?? text(found.title, 300)! }
    },
    /**
     * Add a movie to Radarr and start a search for it. Minimum availability is always "released": a movie that is not
     * out yet is watched for and downloaded when it is (Radarr's RSS sync), never as a cinema recording before that.
     */
    addMovie: async (tmdbId: number, o: { root: string; profile: number }) => {
      const found = await call('radarr', '/api/v3/movie/lookup/tmdb', { query: { tmdbId } })
      if (found?.tmdbId !== tmdbId || !text(found.title, 300)) throw new ServerError('not-found', 'Radarr could not find that movie on TMDB')
      if (int(found.id, 1, MAX_ID)) throw new ServerError('exists', 'That movie is already in Radarr')
      const added = await call('radarr', '/api/v3/movie', { body: { ...found, qualityProfileId: o.profile, rootFolderPath: o.root, monitored: true, minimumAvailability: 'released', addOptions: { searchForMovie: true } } }).finally(() => fresh('radarr'))
      return { title: text(added.title, 300) ?? text(found.title, 300)! }
    },
    /** Jellyfin's libraries and how much is in them (all this phase does with Jellyfin). */
    jellyfin: async () => {
      const [folders, counts] = await Promise.all([call('jellyfin', '/Library/VirtualFolders'), call('jellyfin', '/Items/Counts')])
      return {
        libraries: rows(folders, 'Jellyfin').slice(0, 100).flatMap(f => { const name = text(f?.Name, 100); return name ? [{ name, type: text(f.CollectionType, 40) }] : [] }),
        counts: { movies: int(counts.MovieCount, 0, 1e9) ?? 0, series: int(counts.SeriesCount, 0, 1e9) ?? 0, episodes: int(counts.EpisodeCount, 0, 1e9) ?? 0 },
      }
    },
    /** A Jellyfin request and the short memory, for playback (electron/jellyfin-play.ts). */
    jf: (path: string, opts?: Parameters<typeof call>[2]) => call('jellyfin', path, opts),
    /** A Sonarr / Radarr request that is never remembered (electron/server-space.ts: what is read right before something is changed or deleted). */
    arr: (svc: 'sonarr' | 'radarr', path: string, opts?: Parameters<typeof call>[2]) => call(svc, path, opts),
    cached,
    /** Forget remembered answers: all, one service's, or one kind of one service ('queue'). */
    clear: (svc?: Service, only?: string) => svc ? fresh(svc, only) : cache.clear(),
  }
}
export type Servers = ReturnType<typeof createServers>

// ---------------------------------------------------------------- matching a row to the server

export interface TvdbSources {
  /** TMDB's TVDB id for a TV show (Tmdb.tvdbId). */
  tmdbTvdb: (tmdbId: number) => Promise<number | null>
  /** ani.zip's mapping for an AniList entry. */
  aniZip: (anilistId: number) => Promise<AnimeMap | null>
}

/**
 * The TVDB series a TV / anime row is, saved on the row once known (`tvdb_id`). A TV show: from TMDB's external ids.
 * An anime: from the ani.zip mapping (the service the episode list already comes from), which also says where the
 * entry's episodes sit in the series. Nothing found → null; no title match is ever attempted.
 */
export async function tvdbFor(row: any, src: TvdbSources): Promise<{ tvdb: number | null; map: AnimeMap | null; failed: boolean }> {
  const known = int(row?.tvdb_id, 1, MAX_ID)
  // `failed`: the source could not be asked (offline, not answering), which is not the same as "it has no match".
  let failed = false
  const miss = () => { failed = true; return null }
  if (row?.media_type === 'tv') {
    const tvdb = known ?? (row.tmdb_id ? await src.tmdbTvdb(row.tmdb_id).catch(miss) : null)
    if (tvdb && tvdb !== known) setTvdbId(row.id, tvdb)
    return { tvdb, map: null, failed }
  }
  const map = row?.anilist_id ? await src.aniZip(row.anilist_id).catch(miss) : null
  // The season is saved with the id (`tvdb_season`; -1 = the entry is not one whole-numbered season), so My List counts
  // the same episodes as the title page without asking ani.zip again.
  const season = map?.season ?? -1
  if (map?.tvdb && (map.tvdb !== known || season !== row.tvdb_season)) setTvdbId(row.id, map.tvdb, season)
  return { tvdb: map?.tvdb ?? known, map, failed }
}
/** The TVDB season saved for an anime row (null = none known, or the entry is not one season). */
export const savedSeason = (row: any): number | null => row?.media_type === 'tv' ? null : int(row?.tvdb_season, 0, 10_000)
/** Still coming out: as Home Media's row says, else as the server's own series status does ('continuing' / 'upcoming'). */
export const isReleasing = (row: any, series: any): boolean =>
  typeof row?.airing_status === 'string' && row.airing_status ? row.airing_status === 'RELEASING' || row.airing_status === 'NOT_YET_RELEASED' : series?.status === 'continuing' || series?.status === 'upcoming'

// ---------------------------------------------------------------- anime movies → Radarr

/** app_state: anime movie row id → its TMDB movie id (0 = looked up, no single match: not asked again). */
export const ANIME_MOVIE_STATE = 'anime_movie_tmdb'
export const isAnimeMovie = (row: any): boolean => !!row && row.media_type !== 'movie' && row.media_type !== 'tv' && row.format === 'MOVIE'
export function animeMovieIds(): Record<string, number> {
  try { const v = JSON.parse(getAppState(ANIME_MOVIE_STATE) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}
const norm = (s: unknown) => typeof s === 'string' ? s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '') : ''
/**
 * The TMDB movie an AniList anime movie is, from a TMDB movie search: the same title (its romaji, English or native
 * title against TMDB's title or original title, ignoring case and punctuation) and, when both say, a release year at
 * most one apart. Exactly one such movie, or null — nothing is guessed between two.
 */
export function pickAnimeMovie(row: { title?: string | null; title_en?: string | null; title_jp?: string | null; season_year?: number | null }, items: any[]): number | null {
  const names = new Set([row.title, row.title_en, row.title_jp].map(norm).filter(Boolean))
  const ids = new Set<number>()
  for (const m of items.slice(0, 40)) {
    const id = int(m?.tmdb_id, 1, MAX_ID)
    if (!id || m.media_type !== 'movie' || !(names.has(norm(m.title)) || names.has(norm(m.title_jp)))) continue
    if (row.season_year && m.season_year && Math.abs(row.season_year - m.season_year) > 1) continue
    ids.add(id)
  }
  return ids.size === 1 ? [...ids][0] : null
}
/** An anime movie whose TMDB movie is known, seen as that movie (what Radarr, the status and the player look it up by); any other row as it is. Never written back. */
export function asMovie(row: any, ids = isAnimeMovie(row) ? animeMovieIds() : {}): any {
  const tmdbId = isAnimeMovie(row) ? int(ids[row.id], 1, MAX_ID) : null
  return tmdbId ? { ...row, media_type: 'movie', tmdb_id: tmdbId } : row
}

// ---------------------------------------------------------------- config (database)

// Decrypting the keys (safeStorage) on every read is slow, and loadConfig is read a lot: the result is kept for as long
// as the stored row is the same text (any save changes the text, so nothing stale is ever returned).
let configCache: { raw: string | null; cfg: ServerConfig } | null = null
export function loadConfig(): ServerConfig {
  const raw = getAppState(SERVER_STATE)
  if (!configCache || configCache.raw !== raw) configCache = { raw, cfg: readConfig(raw) }
  return structuredClone(configCache.cfg) // callers change their copy (saveService)
}
function readConfig(raw: string | null): ServerConfig {
  const out: ServerConfig = {}
  try {
    const saved = JSON.parse(raw ?? '{}')
    for (const svc of SERVICES) {
      // The encrypted value is "address\nkey": a key is only ever used with the address it was saved for, so a row
      // rewritten with another address (and the old ciphertext) gives no key at all.
      const c = saved?.[svc], url = text(c?.url, 300), [bound, key] = (dec(typeof c?.key === 'string' ? c.key : undefined) ?? '').split('\n')
      if (!url || !key || bound !== url) continue
      out[svc] = { url, key, outside: c.outside === true, root: text(c.root, 500) ?? undefined, rootAnime: text(c.rootAnime, 500) ?? undefined, rootTamil: text(c.rootTamil, 500) ?? undefined, profile: int(c.profile, 1, MAX_ID) ?? undefined, profileName: text(c.profileName, 100) ?? undefined, ...(svc === 'jellyfin' && typeof c.user === 'string' && /^[0-9a-f-]{32,36}$/i.test(c.user) ? { user: c.user } : {}) }
    }
  } catch { /* nothing saved */ }
  return out
}
export function saveConfig(cfg: ServerConfig) {
  setAppState(SERVER_STATE, JSON.stringify(Object.fromEntries(Object.entries(cfg).map(([svc, c]) => [svc, { ...c, key: enc(`${c!.url}\n${c!.key}`) }]))))
}
/**
 * Change some fields of ONE saved service, in the stored row itself. The other services (and this one's encrypted key)
 * are not rewritten from what loadConfig could read: a service whose key cannot be decrypted just now is left out by
 * loadConfig, and saving that view back would delete it for good. Nothing is written when the service is not saved.
 * Read, change and write happen in one synchronous run (sql.js is synchronous; keep it free of any await), so two
 * changes made at the same time cannot overwrite each other.
 */
export function patchService(svc: Service, patch: Record<string, string | number | undefined>) {
  let saved: any
  try { saved = JSON.parse(getAppState(SERVER_STATE) ?? '{}') } catch { return }
  if (!saved || typeof saved !== 'object' || !saved[svc] || typeof saved[svc] !== 'object') return
  saved[svc] = { ...saved[svc], ...patch }
  setAppState(SERVER_STATE, JSON.stringify(saved))
}
/** What the renderer gets: everything but the key. */
export function publicConfig(cfg: ServerConfig) {
  return Object.fromEntries(SERVICES.map(svc => { const { key, ...rest } = cfg[svc] ?? {}; return [svc, cfg[svc] ? { ...rest, hasKey: !!key } : null] }))
}

/**
 * Save one service's address and key (empty address = forget the service). The key is kept when left empty only while
 * the address stays the same: a saved key is never sent to a newly typed address. Returns a message when refused.
 */
export function saveService(cfg: ServerConfig, svc: Service, input: any): { ok: boolean; message: string } {
  const url = typeof input?.url === 'string' ? input.url.trim() : '', outside = input?.outside === true
  if (!url) { delete cfg[svc]; saveConfig(cfg); return { ok: true, message: `${NAME[svc]} removed` } }
  const address = checkAddress(url, outside)
  if (!address.ok) return address
  const typed = typeof input?.key === 'string' ? input.key.trim() : ''
  if (typed && !KEY_OK.test(typed)) return { ok: false, message: 'That does not look like an API key' }
  const prev = cfg[svc], same = prev?.url === address.url
  const key = typed || (same ? prev?.key : undefined)
  if (!key) return { ok: false, message: prev && !same ? 'The address changed — paste the API key again' : 'Paste the API key' }
  cfg[svc] = { ...(same ? prev : {}), url: address.url, outside, key }
  saveConfig(cfg)
  return { ok: true, message: 'Saved' }
}

// ---------------------------------------------------------------- IPC

/**
 * `notify` tells the renderer that titles were matched in the background (My List asks for its badges again).
 * `deps` exists for the tests: they pass their own handler registry and a stubbed fetch.
 */
export function registerServerHandlers(tmdb: Pick<Tmdb, 'tvdbId'> & Partial<Pick<Tmdb, 'search'>>, notify: () => void = () => {}, deps: { handle: (channel: string, fn: (...args: any[]) => any) => void; fetch: (url: string, init: any) => Promise<any> } = {
  handle: (channel, fn) => ipcMain.handle(channel, fn), fetch: (url, init) => net.fetch(url, init),
}) {
  const api = createServers({ fetch: deps.fetch, config: loadConfig })
  const ready = (svc: Service) => !!loadConfig()[svc]
  const fail = (e: unknown) => ({ ok: false as const, reason: e instanceof ServerError ? e.reason : 'unreachable' as ServerFailure, message: e instanceof ServerError ? e.message : 'Something went wrong talking to the server' })
  const service = (v: unknown): Service | null => SERVICES.includes(v as Service) ? v as Service : null
  /** A library row by id; an anime movie whose TMDB movie is known comes as that movie (asMovie). */
  const rowOf = (id: unknown) => int(id, 1, Number.MAX_SAFE_INTEGER) ? asMovie(getAnimeRow(id as number)) : null
  /**
   * rowOf, with an anime movie looked up on TMDB first: one movie search by its title, done once (the answer — a match
   * or none — is kept). TMDB not answering, or no key: nothing is kept, asked again next time.
   */
  async function resolveRow(id: unknown): Promise<any> {
    const row = rowOf(id)
    if (!isAnimeMovie(row) || !tmdb.search || String(row.id) in animeMovieIds()) return row
    try {
      let hit: number | null = null
      for (const q of [...new Set([row.title_en, row.title].filter((t): t is string => typeof t === 'string' && !!t.trim()))]) {
        hit = pickAnimeMovie(row, (await tmdb.search(q, 'movie')).items)
        if (hit) break
      }
      setAppState(ANIME_MOVIE_STATE, JSON.stringify({ ...animeMovieIds(), [row.id]: hit ?? 0 }))
    } catch { return row }
    return rowOf(id)
  }

  /** ani.zip mappings asked for this session (anilist id → mapping; null = ani.zip has none). A failed request is not remembered. */
  const maps = new Map<number, AnimeMap | null>()
  const src: TvdbSources = {
    tmdbTvdb: id => tmdb.tvdbId(id),
    aniZip: async id => {
      if (maps.has(id)) return maps.get(id)!
      // Same limits as a server request: 10 s, no redirects, size-capped body (a too-large or unreadable answer throws: asked again later).
      const res = await deps.fetch(`https://api.ani.zip/mappings?anilist_id=${id}`, { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000), redirect: 'error' })
      if (res.status !== 200 && res.status !== 404) throw new Error('ani.zip is not answering')
      let json: unknown = null
      if (res.status === 200) { const body = await readCapped(res); try { json = JSON.parse(body) } catch { /* no mapping */ } }
      const map = res.status === 200 ? mapAniZip(json) : null
      maps.set(id, map)
      return map
    },
  }
  const ANIME_MOVIE = 'No TMDB movie was found for this anime movie (or no TMDB key is set), so it cannot be sent to Radarr'
  const unmatched = (row: any): TitleStatus => ({ service: 'sonarr', state: 'unmatched', note: row.media_type === 'tv' ? 'TMDB lists no TheTVDB id for this show, so it cannot be looked up in Sonarr' : 'No TheTVDB match is known for this anime, so it cannot be looked up in Sonarr' })

  /** One title, with everything looked up (TVDB id, the series' episodes). */
  async function statusOf(row: any): Promise<TitleStatus> {
    if (row.media_type === 'movie') {
      if (!ready('radarr')) return { service: 'radarr', state: 'off' }
      const [movies, queue] = await Promise.all([api.movies(), api.queue('radarr').catch(() => [])])
      return movieStatus(movies.get(row.tmdb_id), queue)
    }
    if (isAnimeMovie(row)) return ready('radarr') ? { service: 'radarr', state: 'unmatched', note: ANIME_MOVIE } : { service: 'radarr', state: 'off' }
    if (!ready('sonarr')) return { service: 'sonarr', state: 'off' }
    const anime = row.media_type !== 'tv'
    const { tvdb, map, failed } = await tvdbFor(row, src)
    // Could not ask is not the same as "there is no match": said so, and asked again next time.
    if (!tvdb) return failed ? { service: 'sonarr', state: 'error', note: anime ? 'Could not look this anime up just now (ani.zip is not answering) — try again in a moment' : 'Could not ask TMDB which TheTVDB series this is (no TMDB key, or TMDB is not answering)' } : unmatched(row)
    const [all, queue] = await Promise.all([api.series(), api.queue('sonarr').catch(() => [])])
    const series = all.get(tvdb), status = seriesStatus(series, queue, map ? map.season : savedSeason(row), followedIds().has(row.id))
    if (!series) return status
    const eps = await api.episodes(series.id)
    if (anime && map?.eps.size) {
      // This entry's own episodes, wherever TVDB puts them (one season, part of one, several).
      const number = new Map([...map.eps].map(([n, e]) => [`${e.season}x${e.episode}`, n]))
      status.episodes = ownedEpisodes(eps, (s, e) => number.get(`${s}x${e}`) ?? null)
      Object.assign(status, { have: status.episodes.length, total: map.eps.size, scope: 'entry' })
    } else if (!anime) {
      // ponytail: matched by season / episode number, which TMDB and TheTVDB usually share; where they number a show differently the ticks are missing or off.
      const flat = flattenSeasons(loadSeasons(row.tmdb_id))
      status.episodes = ownedEpisodes(eps, (s, e) => absoluteOf(flat, s, e))
    }
    return status
  }

  // Rows without a TVDB id are looked up in the background, a few at a time, so My List's badges fill in without
  // every title page having been opened. ponytail: "no match" is remembered for this session only, so those are asked again after a restart.
  // A row whose lookup failed (offline, source not answering) is not remembered: the next batch asks again.
  // When a round matched something the renderer is told, since its batch was answered before the round began; its
  // next batch then also starts the round for the rows past the first 40.
  const tried = new Set<number>()
  let filling = false
  async function fillTvdb(rows: any[]) {
    if (filling) return
    filling = true
    let found = false
    try {
      for (const row of rows.filter(r => !tried.has(r.id)).slice(0, 40)) {
        const r = await tvdbFor(row, src)
        if (!r.failed) tried.add(row.id)
        if (r.tvdb && !r.failed) found = true
        await new Promise(r => setTimeout(r, 300))
      }
    } finally { filling = false }
    if (found) notify()
  }

  deps.handle('server:config', () => publicConfig(loadConfig()))
  // Saves the address and key and tries them. They are kept even when the server does not answer (it may just be off).
  deps.handle('server:save', async (_e, svcIn: unknown, input: unknown) => {
    const svc = service(svcIn)
    if (!svc) return { ok: false, message: 'Unknown service', config: publicConfig(loadConfig()) }
    const cfg = loadConfig(), saved = saveService(cfg, svc, input)
    api.clear(svc)
    if (!saved.ok || !cfg[svc]) return { ...saved, config: publicConfig(cfg) }
    try { const t = await api.test(svc); return { ok: true, message: `Connected to ${t.name} ${t.version}`, config: publicConfig(cfg) } } catch (e) {
      return { ok: false, message: `Saved, but: ${fail(e).message}`, config: publicConfig(cfg) }
    }
  })
  // Where new titles go: root folder(s) and quality profile, as picked from the server's own lists.
  deps.handle('server:setOptions', (_e, svcIn: unknown, o: any) => {
    const svc = service(svcIn)
    // Only these fields of this one stored row are written (patchService), not the whole config as it could be read just now.
    if (svc && svc !== 'jellyfin' && loadConfig()[svc])
      patchService(svc, { root: text(o?.root, 500) ?? undefined, rootAnime: svc === 'sonarr' ? text(o?.rootAnime, 500) ?? undefined : undefined, rootTamil: text(o?.rootTamil, 500) ?? undefined, profile: int(o?.profile, 1, MAX_ID) ?? undefined, profileName: text(o?.profileName, 100) ?? undefined })
    return publicConfig(loadConfig())
  })
  deps.handle('server:test', async (_e, svcIn: unknown) => {
    const svc = service(svcIn)
    if (!svc) return fail(null)
    try {
      const t = await api.test(svc)
      return { ok: true as const, ...t, ...(svc === 'jellyfin' ? { jellyfin: await api.jellyfin() } : {}) }
    } catch (e) { return fail(e) }
  })
  deps.handle('server:options', async (_e, svcIn: unknown) => {
    const svc = service(svcIn)
    if (!svc || svc === 'jellyfin') return fail(null)
    try { return { ok: true as const, ...await api.options(svc) } } catch (e) { return fail(e) }
  })
  deps.handle('server:status', async (_e, id: unknown): Promise<TitleStatus | null> => {
    const row = await resolveRow(id)
    if (!row) return null
    const svc = row.media_type === 'movie' || isAnimeMovie(row) ? 'radarr' : 'sonarr'
    // Any failure, a 404 included, is 'error': statusOf reads whole lists (/series, /movie, queue), so a 404 means a wrong
    // address, not a missing title. A missing title is 'absent' because it is not in the list statusOf searched.
    try { return await statusOf(row) } catch (e) { return { service: svc, state: 'error', note: fail(e).message } }
  })
  // My List: every row in one go — one series list, one movie list and the two queues, whatever the number of rows.
  // Only titles that are on the server are returned — and, when Sonarr / Radarr did not answer, its titles as 'error'
  // (never as "not on the server"). Never asks TMDB / ani.zip itself (see fillTvdb).
  deps.handle('server:statuses', async (_e, ids: unknown): Promise<Record<number, TitleStatus>> => {
    const out: Record<number, TitleStatus> = {}
    const sonarr = ready('sonarr'), radarr = ready('radarr')
    if (!Array.isArray(ids) || (!sonarr && !radarr)) return out
    const [series, movies, sq, rq] = await Promise.all([
      sonarr ? api.series().catch(() => null) : null, radarr ? api.movies().catch(() => null) : null,
      sonarr ? api.queue('sonarr').catch((): QueueItem[] => []) : [], radarr ? api.queue('radarr').catch((): QueueItem[] => []) : [],
    ])
    const unknown: any[] = [], am = animeMovieIds(), follow = followedIds()
    for (const raw of getServerRows(ids.slice(0, 20_000).filter(id => int(id, 1, Number.MAX_SAFE_INTEGER)))) {
      const row = asMovie(raw, am)
      let st: TitleStatus | null = null
      if (row.media_type === 'movie') st = movies ? movieStatus(movies.get(row.tmdb_id), rq) : radarr ? { service: 'radarr', state: 'error' } : null
      else if (sonarr && !series && !(row.media_type !== 'tv' && row.format === 'MOVIE')) st = { service: 'sonarr', state: 'error' }
      else if (series && !(row.media_type !== 'tv' && row.format === 'MOVIE')) {
        // To look up: no TVDB id yet, or an anime whose season was never saved (matched before the season was kept).
        if (!row.tvdb_id || (row.media_type !== 'tv' && row.tvdb_season == null)) { if (row.media_type === 'tv' ? row.tmdb_id : row.anilist_id) unknown.push(row) }
        if (!row.tvdb_id) continue
        st = seriesStatus(series.get(row.tvdb_id), sq, savedSeason(row), follow.has(row.id))
      }
      if (st?.state === 'present' || st?.state === 'error') out[row.id] = st
    }
    if (unknown.length) fillTvdb(unknown).catch(() => {})
    return out
  })
  // Ask Sonarr / Radarr to add a title and search for it. The renderer asks the user first (title, folder, quality and,
  // for a series, which seasons: `o.seasons`, and `o.future` = also what comes out later). Without `o.seasons` the
  // seasons ticked by default are taken (seasonChoices); with none to take the request is refused, never widened.
  deps.handle('server:request', async (_e, id: unknown, o: any) => {
    const row = await resolveRow(id)
    if (!row) return { ok: false as const, reason: 'not-found' as ServerFailure, message: 'No such title' }
    const movie = row.media_type === 'movie', anime = !movie && row.media_type !== 'tv'
    const svc = movie || isAnimeMovie(row) ? 'radarr' : 'sonarr', c = loadConfig()[svc]
    try {
      if (!c) throw new ServerError('not-set', `${NAME[svc]} is not set up yet`)
      const root = rootFor(c, row)
      if (!root || !c.profile) throw new ServerError('not-set', `Pick a root folder and a quality profile for ${NAME[svc]} in Settings → Home server first`)
      let title: string, what = 'it'
      // Remembered for "Ready to watch" notifications and the Server page (electron/server-watch.ts).
      const via = o?.via === 'upcoming' || o?.via === 'pick' ? o.via : 'get'
      const track = (ref: number) => recordRequest({ service: svc, ref, animeId: row.id, title, at: new Date().toISOString(), via })
      if (movie) {
        if (!row.tmdb_id) throw new ServerError('not-found', 'This movie has no TMDB id')
        title = (await api.addMovie(row.tmdb_id, { root, profile: c.profile })).title
        track(row.tmdb_id)
        if (via === 'upcoming') return { ok: true as const, message: `${title} was added to Radarr — it downloads by itself when it is out, and you get a notification` }
      } else {
        if (anime && row.format === 'MOVIE') throw new ServerError('not-found', ANIME_MOVIE)
        const { tvdb, map } = await tvdbFor(row, src)
        if (!tvdb) throw new ServerError('not-found', unmatched(row).note!)
        const found = await api.lookupSeries(tvdb)
        if (int(found.id, 1, MAX_ID)) throw new ServerError('exists', 'That series is already in Sonarr')
        if (!await api.seasonChoice()) { // Sonarr 3: the whole series, whatever was ticked (the confirmation said so)
          title = (await api.addSeries(found, { anime, root, profile: c.profile, seasons: [], future: true, whole: true })).title
          track(tvdb)
          return { ok: true as const, message: `${title} was added to Sonarr — the whole series (season choice needs Sonarr 4); it is searching for the episodes now` }
        }
        const choices = seasonChoices(found.seasons, anime, map ? map.season : savedSeason(row))
        const seasons: number[] = o?.seasons === undefined ? choices.filter(s => s.ticked).map(s => s.season) : Array.isArray(o.seasons) ? [...new Set<number>(o.seasons.slice(0, 500))] : [NaN]
        if (seasons.some(n => !choices.some(s => s.season === n))) throw new ServerError('rejected', 'That is not a season of this series')
        if (!seasons.length) throw new ServerError('rejected', 'Pick the seasons to get first')
        // "New episodes" includes every later season: asked for by default for a TV show, only when ticked for an anime entry (its later seasons are other entries).
        const future = isReleasing(row, found) && (anime ? o?.future === true : o?.future !== false)
        title = (await api.addSeries(found, { anime, root, profile: c.profile, seasons, future })).title
        track(tvdb)
        what = `season${seasons.length === 1 ? '' : 's'} ${seasons.sort((a, b) => a - b).map(n => n || 'specials').join(', ')}`
      }
      return { ok: true as const, message: `${title} was added to ${NAME[svc]} — it is searching for ${what} now` }
    } catch (e) {
      if (e instanceof ServerError && e.reason === 'exists') api.clear(svc) // Home Media's list was out of date
      return fail(e)
    }
  })
  // What is downloading, from both services. `fresh` = asked for by hand: skip the short memory.
  deps.handle('server:queue', async (_e, fresh: unknown) => {
    const svcs = (['sonarr', 'radarr'] as const).filter(ready)
    if (fresh === true) for (const s of svcs) api.clear(s, 'queue') // the series / movie lists stay remembered
    const items: QueueItem[] = [], errors: { service: string; message: string }[] = []
    await Promise.all(svcs.map(async s => { try { items.push(...await api.queue(s)) } catch (e) { errors.push({ service: NAME[s], message: fail(e).message }) } }))
    return { configured: svcs.length > 0, items: items.sort((a, b) => b.percent - a.percent), errors }
  })
  // What the playback handlers (electron/jellyfin-play.ts) share with these.
  return { api, src, rowOf, resolveRow, fillTvdb, fail, notify, unmatched, ANIME_MOVIE }
}
export type ServerContext = ReturnType<typeof registerServerHandlers>

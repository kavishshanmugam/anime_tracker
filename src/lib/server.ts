// Home server (Sonarr / Radarr / Jellyfin): what the renderer needs besides window.api.server — whether one is set up,
// My List's status batch, and the wording of statuses.
import type { PlayCaps, ServerConfigView, ServerFolderSpace, ServerQueueItem, ServerStatus } from '@/types'

let config: Promise<ServerConfigView | null> | null = null
/** The saved servers (asked once; Settings calls serverConfigChanged after saving). null = none / not available. */
export const serverConfig = (): Promise<ServerConfigView | null> => config ??= Promise.resolve(window.api?.server.config()).then(c => c ?? null, () => null)
export const serverConfigChanged = () => { config = null; batch = null; files = null; asked.clear(); local = new Set(); listeners.forEach(l => l()) }

// Which rows can be played from the user's own Jellyfin (window.api.play). Filled by one batch request per list of
// rows; read synchronously by watchPath. Empty while unknown, so everything behaves as without a server until told.
let local = new Set<number>()
const asked = new Map<string, number>()
const listeners = new Set<() => void>()
export const hasLocal = (id: number): boolean => local.has(id)
/** For useSyncExternalStore: the set is replaced, never changed in place. */
export const localSet = () => local
export const subscribeLocal = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb) } }
/** Ask which of these rows are on Jellyfin (remembered for a minute per list; `force` asks anyway). Without Jellyfin set up nothing is asked. Never rejects. */
export async function checkLocal(ids: number[], force = false): Promise<void> {
  const c = await serverConfig()
  if (!c?.jellyfin || !ids.length) return
  const key = ids.join()
  if (!force && Date.now() - (asked.get(key) ?? 0) < 60_000) return
  if (asked.size > 50) asked.clear()
  asked.set(key, Date.now())
  const found = await window.api.play.available(ids).catch(() => null)
  if (!found) return
  const next = new Set(local)
  for (const id of ids) if (found[id]) next.add(id); else next.delete(id)
  if (next.size !== local.size || [...next].some(id => !local.has(id))) { local = next; listeners.forEach(l => l()) }
}

/** `play`: Jellyfin is set up, so a title with a file can be played in the app (Radarr alone only shows the mark). */
type Files = { movie: Set<number>; tv: Set<number>; play: boolean }
let files: { at: number; data: Promise<Files> } | null = null
/** TMDB ids with a file on the server ("On your server" on any poster): one request, remembered for a minute. Empty without Jellyfin / Radarr. Never rejects. */
export function serverFiles(): Promise<Files> {
  if (!files || Date.now() - files.at > 60_000) files = { at: Date.now(), data: serverConfig()
    .then(async c => ({ ...(c?.jellyfin || c?.radarr ? await window.api.play.onServer() : { movie: [], tv: [] }), play: !!c?.jellyfin }))
    .then(r => ({ movie: new Set(r.movie), tv: new Set(r.tv), play: r.play }), () => ({ movie: new Set<number>(), tv: new Set<number>(), play: false })) }
  return files.data
}

let batch: { at: number; ids: string; data: Promise<Record<number, ServerStatus>> } | null = null
/**
 * Server status for many library rows, for My List's badges: one request, remembered for a minute. Without Sonarr or
 * Radarr set up nothing is asked at all. Never rejects.
 */
export async function serverStatuses(rows: { id: number; media_type?: string | null; format?: string | null }[]): Promise<Record<number, ServerStatus>> {
  const ids = rows.map(r => r.id)
  const c = await serverConfig()
  if ((!c?.sonarr && !c?.radarr) || !ids.length) return {}
  const key = ids.join()
  // No answer at all: every title 'error' ("Server unavailable"), never "not on the server".
  if (!batch || batch.ids !== key || Date.now() - batch.at > 60_000) batch = { at: Date.now(), ids: key, data: window.api.server.statuses(ids).catch(() => allError(rows)) }
  return batch.data
}

/** Every row 'error' ("Server unavailable"): what a batch that got no answer at all means. Movies are Radarr's. */
export const allError = (rows: { id: number; media_type?: string | null; format?: string | null }[]): Record<number, ServerStatus> =>
  Object.fromEntries(rows.map(r => [r.id, { service: r.media_type === 'movie' || r.format === 'MOVIE' ? 'radarr' : 'sonarr', state: 'error' } as ServerStatus]))

/** Runs `cb` when the main process has matched more titles with the server; the remembered batch is dropped first. Returns the unsubscribe. */
export const onServerChanged = (cb: () => void): (() => void) => window.api?.server.onChanged(() => { batch = null; files = null; cb() }) ?? (() => {})

/** Badge text for a title's server status ('' = nothing to show). */
export function serverLabel(s: ServerStatus | null | undefined): string {
  if (!s || s.state !== 'present') return ''
  if (s.downloading != null) return `Downloading ${s.downloading}%`
  // Nothing on its way: what is there. A download that is stuck (failed, not imported) is said, not shown as progress.
  const label = !s.have ? 'Requested' /* on the server's list, no file yet */ : s.scope === 'movie' || s.have === s.total ? 'On server' : `On server ${s.have}/${s.total}`
  return s.attention ? `${label} · needs attention` : label
}

/** What the numbers in the badge count. */
export function serverScope(s: ServerStatus): string {
  const what = s.scope === 'movie' ? 'Movie file on your home server'
    : s.scope === 'season' ? `Episodes on your home server — season ${s.season} of the series`
    : s.scope === 'entry' ? "Episodes on your home server — this entry's episodes"
    : s.scope === 'seasons' ? `Episodes on your home server — season${s.seasons?.length === 1 ? '' : 's'} ${s.seasons?.join(', ')} (the ones asked for)`
    : 'Episodes on your home server — the whole series, every season'
  return s.attention ? `${what}. A download of it is stuck — see Downloads` : what
}

let caps: Promise<PlayCaps> | null = null
/**
 * Does this PC's <video> play HEVC (Main, and Main 10)? Asked once. Chromium decodes HEVC only through the platform's
 * hardware decoder (in Electron since v22, no switch needed), so it depends on the GPU. mediaCapabilities is the check
 * Chromium recommends: unlike canPlayType it also takes "hardware acceleration off" and the resolution into account.
 * Anything that cannot be asked counts as "no".
 */
export const playCaps = (): Promise<PlayCaps> => caps ??= (async () => {
  // The size asked about is the size the server is then told (main: hevcConditions): 1080p, and 2160p when that plays too.
  const plays = async (codec: string, width = 1920, height = 1080) => {
    const contentType = `video/mp4; codecs="${codec}"`
    try { return (await navigator.mediaCapabilities.decodingInfo({ type: 'file', video: { contentType, width, height, bitrate: width > 1920 ? 40_000_000 : 10_000_000, framerate: 30 } })).supported === true }
    // ponytail: canPlayType knows no picture size, so 4K is not claimed on this path
    catch { try { return width <= 1920 && document.createElement('video').canPlayType(contentType) === 'probably' } catch { return false } }
  }
  const hevc = await plays('hvc1.1.6.L120.90'), hevc10 = hevc && await plays('hvc1.2.4.L120.90')
  return { hevc, hevc10, uhd: hevc && await plays(hevc10 ? 'hvc1.2.4.L153.B0' : 'hvc1.1.6.L153.B0', 3840, 2160) }
})()
/** "H.264, VP9, AV1, HEVC (H.265), HEVC 10-bit, HEVC 4K" */
export const capsText = (c: PlayCaps): string => ['H.264', 'VP9', 'AV1', ...(c.hevc ? [`HEVC (H.265)${c.uhd ? '' : ' up to 1080p'}`] : []), ...(c.hevc10 ? ['HEVC 10-bit'] : []), ...(c.uhd ? ['HEVC 4K'] : [])].join(', ')

/** Bytes → "0.5 GB" / "120 GB" / "2 TB". */
export function fmtBytes(n: number): string {
  const gb = n / 1024 ** 3
  return gb >= 1024 ? `${+(gb / 1024).toFixed(1)} TB` : `${gb >= 10 ? Math.round(gb) : +gb.toFixed(1)} GB`
}
/** The room on a folder's disk, in words. Unknown is said plainly. */
export const spaceText = (s: ServerFolderSpace | null | undefined): string =>
  s?.free == null ? 'space unknown' : `${fmtBytes(s.free)} free${s.total ? ` of ${fmtBytes(s.total)}` : ''}`

/** "00:12:34" / "1.02:03:04" (days.hours:minutes:seconds, as Sonarr / Radarr send it) → "13 min" / "1 d 2 h". */
export function timeLeft(t: string | null): string {
  const m = t ? /^(?:(\d+)\.)?(\d+):(\d\d):(\d\d)$/.exec(t) : null
  if (!m) return ''
  // Rounded once, as whole minutes, then split: 00:59:45 is "1 h 0 min", never "60 min".
  const total = Math.max(1, Math.round((Number(m[1] ?? 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4])) / 60))
  const d = Math.floor(total / 1440), h = Math.floor(total % 1440 / 60), min = total % 60
  return d ? `${d} d ${h} h` : h ? `${h} h ${min} min` : `${min} min`
}

const QUEUE_LABEL: Record<string, string> = {
  downloading: 'Downloading', queued: 'Queued', paused: 'Paused', completed: 'Downloaded', delay: 'Delayed', warning: 'Warning',
  importPending: 'Waiting to import', importing: 'Importing', imported: 'Imported', importBlocked: 'Import blocked',
  failed: 'Failed', failedPending: 'Failed', ignored: 'Ignored', downloadClientUnavailable: 'Download app unavailable', fallback: 'Retrying',
}
export const queueLabel = (q: Pick<ServerQueueItem, 'status'>): string => QUEUE_LABEL[q.status] ?? 'Unknown'

// Home server (Sonarr / Radarr / Jellyfin): what the renderer needs besides window.api.server — whether one is set up,
// My List's status batch, and the wording of statuses.
import type { ServerConfigView, ServerQueueItem, ServerStatus } from '@/types'

let config: Promise<ServerConfigView | null> | null = null
/** The saved servers (asked once; Settings calls serverConfigChanged after saving). null = none / not available. */
export const serverConfig = (): Promise<ServerConfigView | null> => config ??= Promise.resolve(window.api?.server.config()).then(c => c ?? null, () => null)
export const serverConfigChanged = () => { config = null; batch = null }

let batch: { at: number; ids: string; data: Promise<Record<number, ServerStatus>> } | null = null
/**
 * Server status for many library rows, for My List's badges: one request, remembered for a minute. Without Sonarr or
 * Radarr set up nothing is asked at all. Never rejects.
 */
export async function serverStatuses(ids: number[]): Promise<Record<number, ServerStatus>> {
  const c = await serverConfig()
  if ((!c?.sonarr && !c?.radarr) || !ids.length) return {}
  const key = ids.join()
  if (!batch || batch.ids !== key || Date.now() - batch.at > 60_000) batch = { at: Date.now(), ids: key, data: window.api.server.statuses(ids).catch(() => ({})) }
  return batch.data
}

/** Runs `cb` when the main process has matched more titles with the server; the remembered batch is dropped first. Returns the unsubscribe. */
export const onServerChanged = (cb: () => void): (() => void) => window.api?.server.onChanged(() => { batch = null; cb() }) ?? (() => {})

/** Badge text for a title's server status ('' = nothing to show). */
export function serverLabel(s: ServerStatus | null | undefined): string {
  if (!s || s.state !== 'present') return ''
  if (s.downloading != null) return `Downloading ${s.downloading}%`
  if (!s.have) return 'Requested' // on the server's list, no file yet
  return s.scope === 'movie' || s.have === s.total ? 'On server' : `On server ${s.have}/${s.total}`
}

/** What the numbers in the badge count. */
export function serverScope(s: ServerStatus): string {
  return s.scope === 'movie' ? 'Movie file on your home server'
    : s.scope === 'season' ? `Episodes on your home server — season ${s.season} of the series`
    : s.scope === 'entry' ? "Episodes on your home server — this entry's episodes"
    : 'Episodes on your home server — the whole series, every season'
}

/** "00:12:34" / "1.02:03:04" (days.hours:minutes:seconds, as Sonarr / Radarr send it) → "13 min" / "1 d 2 h". */
export function timeLeft(t: string | null): string {
  const m = t ? /^(?:(\d+)\.)?(\d+):(\d\d):(\d\d)$/.exec(t) : null
  if (!m) return ''
  const d = Number(m[1] ?? 0), h = Number(m[2]), min = Number(m[3]) + (Number(m[4]) >= 30 ? 1 : 0)
  return d ? `${d} d ${h} h` : h ? `${h} h ${min} min` : `${Math.max(1, min)} min`
}

const QUEUE_LABEL: Record<string, string> = {
  downloading: 'Downloading', queued: 'Queued', paused: 'Paused', completed: 'Downloaded', delay: 'Delayed', warning: 'Warning',
  importPending: 'Waiting to import', importing: 'Importing', imported: 'Imported', importBlocked: 'Import blocked',
  failed: 'Failed', failedPending: 'Failed', ignored: 'Ignored', downloadClientUnavailable: 'Download app unavailable', fallback: 'Retrying',
}
export const queueLabel = (q: Pick<ServerQueueItem, 'status'>): string => QUEUE_LABEL[q.status] ?? 'Unknown'

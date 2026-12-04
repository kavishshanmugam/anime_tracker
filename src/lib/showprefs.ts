// Per-show playback memory: speed and preferred source, persisted in app_state (same idea as resume.ts).
// Keyed by the show's DB id. Sub/Dub per show predates this and keeps its own `audio_show_<id>` keys
// (shared with AudioToggle on the show page).

export interface ShowPrefs { rate?: number; providerId?: string; at?: number }

const KEY = 'show_prefs'
const MAX = 500
let map: Record<string, ShowPrefs> | null = null
let loading: Promise<Record<string, ShowPrefs>> | null = null

export function loadShowPrefs(): Promise<Record<string, ShowPrefs>> {
  if (map) return Promise.resolve(map)
  loading ??= (async () => {
    try { map = JSON.parse((await window.api?.db.getAppState(KEY)) ?? '{}') ?? {} } catch { map = {} }
    return map!
  })()
  return loading
}

export function getShowPrefs(animeId: number): ShowPrefs | undefined {
  return map?.[animeId]
}

/** Newest `max` shows are kept. */
export function mergeShowPrefs(all: Record<string, ShowPrefs>, animeId: number, patch: ShowPrefs, now: number, max = MAX): Record<string, ShowPrefs> {
  const next: Record<string, ShowPrefs> = { ...all, [animeId]: { ...all[animeId], ...patch, at: now } }
  return Object.fromEntries(Object.entries(next).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, max))
}

export function setShowPrefs(animeId: number, patch: ShowPrefs) {
  if (!map || !Number.isFinite(animeId)) return
  map = mergeShowPrefs(map, animeId, patch, Date.now())
  window.api?.db.setAppState(KEY, JSON.stringify(map)).catch(() => {})
}

/** What a show remembers wins over the global defaults; everything else falls through. */
export function withShowPrefs<T extends { rate: number }>(global: T, show?: ShowPrefs): T {
  return show && typeof show.rate === 'number' && show.rate > 0 ? { ...global, rate: show.rate } : global
}

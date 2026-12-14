// Command palette actions (Ctrl+K): the registry, the "Continue watching" entries and the filter.
import type { AnimeWithEntry } from '@/types'
import { ANIME_TABS, NAV } from '@/lib/nav'
import { pickRandom } from '@/lib/recommend'
import { computeUpNext, type ScheduleRow } from '@/lib/upnext'
import { watchPath } from '@/lib/watch'
import { displayTitle } from '@/lib/title'

export interface PaletteCtx {
  navigate: (to: string) => void
  library: AnimeWithEntry[]
  toast: (message: string) => void
}
export interface PaletteAction {
  id: string
  label: string
  hint?: string
  run: (ctx: PaletteCtx) => void | Promise<void>
}

/** Settings → Library & Data → "Export JSON backup" (shared with the palette). */
export async function exportBackup(toast: (message: string) => void): Promise<void> {
  if (!window.api) return
  try {
    const data = await window.api.db.exportData()
    const path = await window.api.fs.selectSavePath('home-media-backup.json')
    if (!path) return
    await window.api.fs.writeFile(path, data)
    await window.api.db.setAppState('last_export', new Date().toISOString())
    toast('Library exported')
  } catch { toast('Export failed') }
}

const PAGES = [
  ...NAV,
  ...ANIME_TABS.filter(t => t.to !== '/anime'),
  { to: '/stats', label: 'Stats', desc: 'Your watching in numbers' },
  { to: '/wrapped', label: 'Year in review', desc: 'This year: episodes, top genres, streaks' },
  { to: '/settings', label: 'Settings', desc: 'Profile, playback, sources, accounts, home server, data' },
  { to: '/settings?tab=server', label: 'Automatic picks (Settings)', desc: 'Movies picked for you and requested by themselves (Settings → Home server)' },
]

/** Every fixed action. "Continue watching" entries depend on the library and come from continueActions(). */
export const ACTIONS: PaletteAction[] = [
  ...PAGES.map((p): PaletteAction => ({ id: `go:${p.to}`, label: `Go to ${p.label}`, hint: p.desc, run: ({ navigate }) => navigate(p.to) })),
  {
    id: 'surprise', label: 'Surprise me', hint: 'Open a random show from Plan to Watch',
    run: ({ library, navigate, toast }) => {
      const pick = pickRandom(library)
      if (pick) navigate(`/anime/${pick.id}`) // library rows → local id
      else toast('Nothing in Plan to Watch yet')
    },
  },
  {
    id: 'sync', label: 'Sync accounts now', hint: 'Send your whole library to AniList / MyAnimeList',
    run: async ({ navigate, toast }) => {
      const st = await window.api.accounts.status()
      if (!st.anilist?.connected && !st.mal?.connected) { toast('No account connected yet'); navigate('/settings?tab=accounts'); return }
      toast('Syncing whole library… (about a second per show)')
      const r = await window.api.accounts.syncAll()
      toast(r.message ?? `Synced ${r.pushed} shows`)
    },
  },
  { id: 'export', label: 'Export backup', hint: 'Save your library as a JSON file', run: ({ toast }) => exportBackup(toast) },
]

/** "Continue watching <show> — Ep N" for the shows you watched most recently whose next episode is out. */
export function continueActions(library: AnimeWithEntry[], schedule: ScheduleRow[], now = Date.now(), max = 3): PaletteAction[] {
  return computeUpNext(library, schedule, now).ready
    .sort((a, b) => (b.anime.entry?.last_watched_at ?? '').localeCompare(a.anime.entry?.last_watched_at ?? ''))
    .slice(0, max)
    .map(({ anime, nextEp }) => ({
      id: `continue:${anime.id}`,
      label: `Continue watching ${displayTitle(anime)} — Ep ${nextEp}`,
      run: ({ navigate }) => navigate(watchPath(anime, nextEp)),
    }))
}

/** Arrow-key movement in a list of `count` rows: stays inside 0…count-1, and is 0 for an empty list (never -1). */
export const moveIndex = (index: number, delta: number, count: number) => Math.max(0, Math.min(index + delta, count - 1))

/** Actions whose label contains the query (case-insensitive). An empty query keeps them all. */
export function filterActions<T extends { label: string }>(actions: T[], query: string): T[] {
  const q = query.trim().toLowerCase()
  return q ? actions.filter(a => a.label.toLowerCase().includes(q)) : actions
}

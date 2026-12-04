// Pure logic for My List (filters, sort) — no DOM, no IPC. Covered by scripts/test-library.ts.
import type { Anime, LibraryEntry } from '../types'
import { displayTitle } from './title'

export type LibraryItem = Anime & { entry: LibraryEntry }

// ---------- Filters ----------

/** Select values are kept as strings ('' = any) so they map straight onto <select> and localStorage. */
export interface LibraryFilters {
  /** Show must have every one of these (AniList genres, plus tags such as "Isekai"). */
  genres: string[]
  format: string
  /** Only `yearFrom` = that exact year; both = inclusive range; only `yearTo` = up to that year. */
  yearFrom: string
  yearTo: string
  /** Your own score (1–10). Unscored shows drop out as soon as either bound is set. */
  scoreMin: string
  scoreMax: string
  studio: string
  audio: '' | 'dub' | 'dub_complete' | 'sub_only'
  airing: '' | 'RELEASING' | 'FINISHED'
}

export const NO_FILTERS: LibraryFilters = { genres: [], format: '', yearFrom: '', yearTo: '', scoreMin: '', scoreMax: '', studio: '', audio: '', airing: '' }

/** Filters as saved in localStorage; anything unreadable falls back to "no filters". */
export function parseFilters(raw: string | null | undefined): LibraryFilters {
  try {
    const j = JSON.parse(raw ?? '')
    const out: any = { ...NO_FILTERS }
    for (const k of Object.keys(NO_FILTERS) as (keyof LibraryFilters)[]) {
      const want = NO_FILTERS[k]
      if (Array.isArray(want)) { if (Array.isArray(j[k])) out[k] = j[k].filter((x: unknown) => typeof x === 'string') }
      else if (typeof j[k] === 'string') out[k] = j[k]
    }
    return out
  } catch { return NO_FILTERS }
}

/** How many filters are switched on (a range or a multi-pick counts once). */
export function activeFilterCount(f: LibraryFilters): number {
  return [f.genres.length, f.format, f.yearFrom || f.yearTo, f.scoreMin || f.scoreMax, f.studio, f.audio, f.airing].filter(Boolean).length
}

const jsonList = (s: string | null | undefined): string[] => { try { const j = JSON.parse(s ?? '[]'); return Array.isArray(j) ? j : [] } catch { return [] } }

export function yearInRange(year: number | null | undefined, from: string, to: string): boolean {
  if (!from && !to) return true
  if (!year) return false
  if (from && !to) return year === Number(from)
  return (!from || year >= Number(from)) && year <= Number(to)
}

/** Everything except the dub filter, which needs the dub lists (applied by the page). */
export function matchesFilters(item: LibraryItem, f: LibraryFilters): boolean {
  if (f.genres.length) {
    const have = new Set([...jsonList(item.genres), ...jsonList(item.tags)])
    if (!f.genres.every(g => have.has(g))) return false
  }
  if (f.format && item.format !== f.format) return false
  if (!yearInRange(item.season_year, f.yearFrom, f.yearTo)) return false
  if (f.scoreMin || f.scoreMax) {
    const s = item.entry.my_score
    if (!s || (f.scoreMin && s < Number(f.scoreMin)) || (f.scoreMax && s > Number(f.scoreMax))) return false
  }
  if (f.studio && item.studio !== f.studio) return false
  if (f.airing && item.airing_status !== f.airing) return false
  return true
}

// ---------- Sort ----------

export type LibrarySort = 'last_updated' | 'title' | 'score' | 'progress' | 'year'

export const LIBRARY_SORTS: { value: LibrarySort; label: string }[] = [
  { value: 'last_updated', label: 'Last watched' },
  { value: 'title', label: 'Title A-Z' },
  { value: 'score', label: 'Score' },
  { value: 'progress', label: 'Progress' },
  { value: 'year', label: 'Year (newest)' },
]

/** Sorted copy. Missing values (no score, no year, never watched) go last. */
export function sortLibrary<T extends LibraryItem>(items: T[], key: LibrarySort): T[] {
  const sorted = [...items]
  switch (key) {
    case 'title': return sorted.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)))
    case 'score': return sorted.sort((a, b) => (b.entry.my_score ?? 0) - (a.entry.my_score ?? 0))
    case 'progress': return sorted.sort((a, b) => b.entry.progress - a.entry.progress)
    case 'year': return sorted.sort((a, b) => (b.season_year ?? 0) - (a.season_year ?? 0))
    default: return sorted.sort((a, b) => (b.entry.last_watched_at ?? '').localeCompare(a.entry.last_watched_at ?? ''))
  }
}

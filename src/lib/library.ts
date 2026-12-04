// Pure logic for My List (filters, sort, custom tags, bulk edits) — no DOM, no IPC. Covered by scripts/test-library.ts.
import type { Anime, LibraryEntry, MyStatus } from '../types'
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
  /** Your own tags / lists; a show needs every one picked. */
  tags: string[]
  audio: '' | 'dub' | 'dub_complete' | 'sub_only'
  airing: '' | 'RELEASING' | 'FINISHED'
}

export const NO_FILTERS: LibraryFilters = { genres: [], format: '', yearFrom: '', yearTo: '', scoreMin: '', scoreMax: '', studio: '', tags: [], audio: '', airing: '' }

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
  return [f.genres.length, f.format, f.yearFrom || f.yearTo, f.scoreMin || f.scoreMax, f.studio, f.tags.length, f.audio, f.airing].filter(Boolean).length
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
  if (f.tags.length) {
    const have = new Set(parseTags(item.entry.custom_tags).map(tagKey))
    if (!f.tags.every(t => have.has(tagKey(t)))) return false
  }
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

// ---------- Custom tags / lists ----------
// Stored in library_entry.custom_tags as "Comfort shows,Rewatch" — the comma-separated text the show page has always
// written, so existing tags keep working. A tag (or "list") exists for as long as at least one show carries it.
// ponytail: no table of tags — an empty list can't exist. Add one if lists need colours, order or to exist while empty.

/** Tidy a name as typed: commas are the separator, so they become spaces. */
export const cleanTag = (name: string): string => name.replace(/,/g, ' ').replace(/\s+/g, ' ').trim()
/** Tags are compared without regard to case ("comfort" is "Comfort"). */
const tagKey = (name: string): string => cleanTag(name).toLowerCase()

const dedupe = (names: string[]): string[] => {
  const seen = new Set<string>()
  return names.map(cleanTag).filter(n => n && !seen.has(n.toLowerCase()) && seen.add(n.toLowerCase()))
}

export const parseTags = (raw: string | null | undefined): string[] => dedupe((raw ?? '').split(','))
/** Back to the stored form (null when there are none). */
export const formatTags = (tags: string[]): string | null => dedupe(tags).join(',') || null

export const addTag = (raw: string | null | undefined, name: string): string | null => formatTags([...parseTags(raw), name])
export const removeTag = (raw: string | null | undefined, name: string): string | null =>
  formatTags(parseTags(raw).filter(t => tagKey(t) !== tagKey(name)))
/** Rename in place; renaming onto a tag the show already has merges the two. */
export const renameTag = (raw: string | null | undefined, from: string, to: string): string | null =>
  formatTags(parseTags(raw).map(t => (tagKey(t) === tagKey(from) ? to : t)))
export const hasTag = (raw: string | null | undefined, name: string): boolean => parseTags(raw).some(t => tagKey(t) === tagKey(name))

/** Every tag in use with how many shows carry it, A–Z. The first spelling seen names the tag. */
export function tagCounts(items: { entry: { custom_tags: string | null } }[]): { name: string; count: number }[] {
  const byKey = new Map<string, { name: string; count: number }>()
  for (const item of items) for (const name of parseTags(item.entry.custom_tags)) {
    const cur = byKey.get(tagKey(name))
    if (cur) cur.count++; else byKey.set(tagKey(name), { name, count: 1 })
  }
  return [...byKey.values()].sort((a, b) => a.name.localeCompare(b.name))
}

// ---------- Bulk edit ----------

export type BulkAction = { status: MyStatus } | { score: number | null } | { tag: string }

/**
 * What to write for one ticked show, or null to leave it alone (already has it / can't apply).
 * Completing follows the single-show "Mark completed": progress jumps to the last episode and a finish date is set;
 * shows that are still airing or haven't started are skipped, as in the franchise watch order.
 */
export function bulkPatch(item: LibraryItem, action: BulkAction, today: string): Partial<LibraryEntry> | null {
  const e = item.entry
  if ('tag' in action) return !cleanTag(action.tag) || hasTag(e.custom_tags, action.tag) ? null : { custom_tags: addTag(e.custom_tags, action.tag) }
  if ('score' in action) return (e.my_score ?? null) === action.score ? null : { my_score: action.score }
  if (e.my_status === action.status) return null
  if (action.status !== 'completed') return { my_status: action.status }
  if (item.airing_status === 'RELEASING' || item.airing_status === 'NOT_YET_RELEASED') return null
  return { my_status: 'completed', progress: item.episodes_total ?? e.progress, finished_at: e.finished_at ?? today }
}

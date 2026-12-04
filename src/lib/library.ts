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
    if (!['dub', 'dub_complete', 'sub_only'].includes(out.audio)) out.audio = ''
    if (!['RELEASING', 'FINISHED'].includes(out.airing)) out.airing = ''
    return out
  } catch { return NO_FILTERS }
}

/** How many filters are switched on (a range or a multi-pick counts once). */
export function activeFilterCount(f: LibraryFilters): number {
  return [f.genres.length, f.format, f.yearFrom || f.yearTo, f.scoreMin || f.scoreMax, f.studio, f.tags.length, f.audio, f.airing].filter(Boolean).length
}

/** What the filter controls currently offer (derived from the shows in the list). */
export interface FilterOptions { genres: string[]; formats: string[]; years: string[]; studios: string[]; tags: string[] }

/**
 * Drop saved picks the controls can no longer show (the last show from that studio was removed, a tag was deleted…),
 * so a filter is never on while its control reads "Any". Tags follow their current spelling.
 * Returns `f` itself when nothing changed. Only call once the list has really loaded.
 */
export function pruneFilters(f: LibraryFilters, o: FilterOptions): LibraryFilters {
  const keep = (v: string, list: string[]) => (list.includes(v) ? v : '')
  const next: LibraryFilters = {
    ...f,
    genres: f.genres.filter(g => o.genres.includes(g)),
    tags: dedupe(f.tags.map(t => o.tags.find(k => tagKey(k) === tagKey(t)) ?? '')),
    format: keep(f.format, o.formats), studio: keep(f.studio, o.studios),
    yearFrom: keep(f.yearFrom, o.years), yearTo: keep(f.yearTo, o.years),
  }
  return JSON.stringify(next) === JSON.stringify(f) ? f : next
}

/**
 * Browse: year picks → AniList search variables. One year = that season year; a range goes by start date.
 * `startDate_greater` / `_lesser` are exclusive and a date known only to the year is stored as YYYY0000, hence the -1.
 */
export function browseYearVars(year: string, yearTo: string): { year?: number; after?: number; before?: number } {
  if (!yearTo) return year ? { year: Number(year) } : {}
  return { ...(year ? { after: Number(year) * 10000 - 1 } : {}), before: (Number(yearTo) + 1) * 10000 }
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

/** The spelling already in use for this tag ("comfort" → "Comfort"), or the name tidied up if it is new. */
export const canonicalTag = (name: string, known: string[]): string => known.find(k => tagKey(k) === tagKey(name)) ?? cleanTag(name)
/** `known` = tags already in use across the list, so one tag keeps one spelling. */
export const addTag = (raw: string | null | undefined, name: string, known: string[] = []): string | null =>
  formatTags([...parseTags(raw), canonicalTag(name, known)])
export const removeTag = (raw: string | null | undefined, name: string): string | null =>
  formatTags(parseTags(raw).filter(t => tagKey(t) !== tagKey(name)))
/** Rename in place; renaming onto a tag the show already has merges the two. */
export const renameTag = (raw: string | null | undefined, from: string, to: string): string | null =>
  formatTags(parseTags(raw).map(t => (tagKey(t) === tagKey(from) ? to : t)))
export const hasTag = (raw: string | null | undefined, name: string): boolean => parseTags(raw).some(t => tagKey(t) === tagKey(name))

/**
 * Every tag in use with how many shows carry it, A–Z. Where spellings differ between shows, the commonest names the
 * tag (ties: alphabetical), so the name doesn't depend on the order of the list.
 */
export function tagCounts(items: { entry: { custom_tags: string | null } }[]): { name: string; count: number }[] {
  const byKey = new Map<string, Map<string, number>>()
  for (const item of items) for (const name of parseTags(item.entry.custom_tags)) {
    const spellings = byKey.get(tagKey(name)) ?? new Map<string, number>()
    byKey.set(tagKey(name), spellings.set(name, (spellings.get(name) ?? 0) + 1))
  }
  return [...byKey.values()].map(spellings => {
    const ranked = [...spellings].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    return { name: ranked[0][0], count: ranked.reduce((n, s) => n + s[1], 0) }
  }).sort((a, b) => a.name.localeCompare(b.name))
}

// ---------- Bulk edit ----------

export type BulkAction = { status: MyStatus } | { score: number | null } | { tag: string }

/**
 * What to write for one ticked show, or null to leave it alone (already has it / can't apply).
 * Completing follows the single-show "Mark completed": progress jumps to the last episode and a finish date is set;
 * shows that are still airing or haven't started are skipped, as in the franchise watch order.
 * `knownTags` = tags already in use, so a new tag reuses the existing spelling.
 */
export function bulkPatch(item: LibraryItem, action: BulkAction, today: string, knownTags: string[] = []): Partial<LibraryEntry> | null {
  const e = item.entry
  if ('tag' in action) return !cleanTag(action.tag) || hasTag(e.custom_tags, action.tag) ? null : { custom_tags: addTag(e.custom_tags, action.tag, knownTags) }
  if ('score' in action) return (e.my_score ?? null) === action.score ? null : { my_score: action.score }
  if (e.my_status === action.status) return null
  if (action.status !== 'completed') return { my_status: action.status }
  if (item.airing_status === 'RELEASING' || item.airing_status === 'NOT_YET_RELEASED') return null
  return { my_status: 'completed', progress: item.episodes_total ?? e.progress, finished_at: e.finished_at ?? today }
}

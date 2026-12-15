// Seen: one click on a card or a title page = "I've watched this". It is the tracker's own Completed status (progress
// full, finished today, rating untouched), so Anime → Tracking's Completed list is the same data. Seen titles leave the
// suggestion rows (Home, Movies, TV, Anime, For You, Coming soon: `unseenOnly`, the one filter they all use) and are
// listed under My List → Watched, with Rewatch and Undo seen. Pages that show a whole list (franchise pages, search,
// studio / staff pages, Server) keep them, with a ✓ Seen mark.
// A title on My List that is marked seen leaves it, and its downloads stop quietly (statusChanged's Completed path; files
// are kept). Undo puts back exactly what it was, as saved when it was marked (`seen_before` in app_state).
import type { Anime, LibraryEntry, MyStatus } from '@/types'
import { mediaTypeOf, type MediaFilter } from './media'
import { statusChanged } from './mylist'

export const isSeen = (e: Pick<LibraryEntry, 'my_status'> | null | undefined): boolean => e?.my_status === 'completed'

/** Suggestion rows without what is seen. `seen` = useMyList().seen; `match` names an item as My List does. */
export const unseenOnly = <T, M>(items: T[], seen: (m: M) => boolean, match: (t: T) => M): T[] => items.filter(t => !seen(match(t)))

/** What "Seen" writes: Completed, every episode, finished today. A title without an episode count keeps its progress (a movie: 1). */
export function seenPatch(anime: Pick<Anime, 'episodes_total' | 'media_type'>, entry: Pick<LibraryEntry, 'progress'> | null | undefined, today: string): Partial<LibraryEntry> {
  return { my_status: 'completed', progress: anime.episodes_total ?? Math.max(entry?.progress ?? 0, anime.media_type === 'movie' ? 1 : 0), finished_at: today }
}

/** What a title was before it was marked seen; null = it was not in the library at all. */
// Every field Seen can touch (the status rule in the main process may add a start date): Undo writes all of them back.
const FIELDS = ['my_status', 'progress', 'started_at', 'finished_at', 'last_watched_at'] as const
type Saved = Pick<LibraryEntry, (typeof FIELDS)[number]>
export type Before = Saved | null
const KEY = 'seen_before'
const load = async (): Promise<Record<string, Before>> => {
  try { const v = JSON.parse(await window.api.db.getAppState(KEY) ?? '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {} } catch { return {} }
}
// Every read-modify-write of the map runs one after the other (two cards marked at once must not lose one).
let queue: Promise<unknown> = Promise.resolve()
const locked = <T>(fn: () => Promise<T>): Promise<T> => { const p = queue.then(fn); queue = p.catch(() => {}); return p }
// ponytail: one JSON map in app_state; a stale entry (status changed by hand after Seen) stays until Undo / Rewatch
// takes it. A column on library_entry if this ever needs to be exact.
export const rememberBefore = (id: number, entry: Partial<Saved> | null | undefined) => locked(async () => {
  const all = await load()
  all[id] = entry ? Object.fromEntries(FIELDS.map(f => [f, entry[f] ?? (f === 'progress' ? 0 : f === 'my_status' ? 'plan_to_watch' : null)])) as Saved : null
  await window.api.db.setAppState(KEY, JSON.stringify(all))
})
/** The saved state, removed from the store. undefined = nothing saved (completed some other way, or before 0.11). */
export const takeBefore = (id: number): Promise<Before | undefined> => locked(async () => {
  const all = await load()
  if (!(id in all)) return undefined
  const b = all[id]
  delete all[id]
  await window.api.db.setAppState(KEY, JSON.stringify(all))
  return b
})

/**
 * Undo seen: the saved state back exactly; 'remove' = it was only marked seen (not in the library before). Nothing saved:
 * back to unwatched — Plan to Watch from the start, as a movie's "Mark unwatched" does (undoSeenById does not ask the
 * server for it then: it shows on My List as "Not on the server yet" with Get it).
 */
export function undoPatch(before: Before | undefined): Partial<LibraryEntry> | 'remove' {
  if (before === null) return 'remove'
  if (!before) return { my_status: 'plan_to_watch', progress: 0, finished_at: null }
  return Object.fromEntries(FIELDS.filter(f => f in before).map(f => [f, before[f]])) as Partial<LibraryEntry>
}

/**
 * Mark one title seen, by its id: the state before is saved, the entry written, and My List / the server follow
 * (statusChanged: off My List → downloads stop quietly). `entry` = the entry as it is now (null = not in the library).
 */
export async function markSeenById(id: number, anime: Pick<Anime, 'episodes_total' | 'media_type'>, entry: Partial<Saved> | null | undefined, today: string, toast: (m: string) => void) {
  await rememberBefore(id, entry)
  await window.api.db.upsertLibraryEntry({ anime_id: id, ...seenPatch(anime, entry as any, today), ...(entry ? {} : { source: 'browse' }) })
  await statusChanged(id, entry?.my_status, 'completed', toast)
}

/**
 * Undo seen for one title, by its id alone (a toast's Undo may run after the page moved on to another title): the entry
 * is read fresh, the saved state written back (or the entry removed), and My List / the server follow.
 */
export async function undoSeenById(id: number, toast: (m: string) => void) {
  const now = await window.api.db.getLibraryEntry(id)
  const before = await takeBefore(id), p = undoPatch(before)
  if (p === 'remove') { await window.api.db.deleteLibraryEntry(id); await statusChanged(id, now?.my_status, null, toast) }
  else {
    await window.api.db.upsertLibraryEntry({ anime_id: id, ...p })
    // Nothing saved: never a download from an Undo. A saved My List state is put back as it was (its stopped downloads go on).
    if (before) await statusChanged(id, now?.my_status, p.my_status, toast)
  }
}

/** Rewatch: Watching again from the start, one more rewatch counted (the title page's "Start rewatch" does the same). */
export const rewatchPatch = (entry: Pick<LibraryEntry, 'rewatch_count'> | null | undefined, today: string): Partial<LibraryEntry> =>
  ({ my_status: 'watching' as MyStatus, progress: 0, rewatch_count: (entry?.rewatch_count ?? 0) + 1, started_at: today, finished_at: null })

/** My List → Watched: every seen title (one kind with `filter`), the last finished first. */
export function watchedList<T extends Pick<Anime, 'media_type' | 'format'> & { entry?: Pick<LibraryEntry, 'my_status' | 'finished_at' | 'updated_at'> | null }>(entries: T[], filter: MediaFilter = ''): T[] {
  const when = (e: T) => e.entry?.finished_at ?? e.entry?.updated_at?.slice(0, 10) ?? ''
  return entries.filter(e => isSeen(e.entry) && (!filter || mediaTypeOf(e) === filter))
    .sort((a, b) => when(b).localeCompare(when(a)) || (b.entry?.updated_at ?? '').localeCompare(a.entry?.updated_at ?? ''))
}

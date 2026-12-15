// My List: one list for movies, TV and anime = the library entries that are Watching or Plan to Watch (the anime
// tracker's own statuses, so Anime → Tracking keeps working as before). Adding a title to it — the "+ My List" toggle,
// or ONE status change into Watching / Plan to Watch made by hand — also asks the home server for it
// (window.api.server.listAdd: a movie from Radarr, a series' next 2 unwatched episodes from Sonarr). Entries that were
// already in the library are never sent by themselves, and bulk edits, imports and AniList / MAL sync never send anything.
// Removing (the toggle, Drop / On hold / Remove from my lists) stops further downloads and asks: keep or delete what is there.
import type { AnimeWithEntry, LibraryEntry, MyStatus, ServerStatus, TmdbItem } from '@/types'
import { serverConfigChanged } from '@/lib/server'
import { dayKey } from '@/lib/stats'
import { isSeen, rewatchPatch, takeBefore } from '@/lib/seen'

/** The server was asked something for a title: the title page's home-server box and the badges read again. */
export const serverChanged = () => { serverConfigChanged(); window.dispatchEvent(new Event('mylist:server')) }

/** Mirrored in electron/server-list.ts (LISTED). */
export const LISTED: MyStatus[] = ['watching', 'plan_to_watch']
export const inMyList = (e: Pick<LibraryEntry, 'my_status'> | null | undefined): boolean => !!e && LISTED.includes(e.my_status)

/** How a card names its title: a saved row id, an AniList / MAL id, or a TMDB type + id. */
export interface ListMatch { id?: number | null; anilistId?: number | null; malId?: number | null; type?: string | null; tmdbId?: number | null }
type Row = Pick<AnimeWithEntry, 'id' | 'anilist_id' | 'mal_id' | 'media_type' | 'tmdb_id'>
/** The library row a card means, if it is saved (useMyList's rowOf; the seen filter goes through it too). */
export function rowMatcher<T extends Row>(entries: T[]): (m: ListMatch) => T | undefined {
  const byId = new Map(entries.map(e => [e.id, e])), byAl = new Map(entries.filter(e => e.anilist_id).map(e => [e.anilist_id, e]))
  const byTmdb = new Map(entries.filter(e => e.tmdb_id).map(e => [`${e.media_type}-${e.tmdb_id}`, e]))
  const byMal = new Map(entries.filter(e => e.mal_id).map(e => [e.mal_id, e])) // MAL imports have no AniList id until fetched
  return m => (m.id ? byId.get(m.id) : undefined) ?? (m.anilistId ? byAl.get(m.anilistId) : undefined)
    ?? (m.malId ? byMal.get(m.malId) : undefined) ?? (m.tmdbId ? byTmdb.get(`${m.type}-${m.tmdbId}`) : undefined)
}

/** Ask the home server for a title that was just put in My List (the entry is written already). The message to show. */
export async function sendToServer(animeId: number): Promise<string> {
  const r = await window.api?.server.listAdd(animeId).catch(() => null)
  serverChanged()
  return r?.message ?? 'Added to My List'
}

/**
 * Put a title in My List: Plan to Watch (Watching when it has progress and is not finished), then ask the server.
 * Already in it: only the server is asked (an entry from before 0.9 that is "Not on the server yet" → Get it).
 * Seen (Completed): a rewatch, as My List → Watched's Rewatch — from the start, so the server gets the first episodes.
 */
export async function addToMyList(animeId: number, entry: Pick<LibraryEntry, 'my_status' | 'progress' | 'rewatch_count'> | null | undefined): Promise<string> {
  if (isSeen(entry)) {
    await takeBefore(animeId)
    await window.api.db.upsertLibraryEntry({ anime_id: animeId, ...rewatchPatch(entry, dayKey(new Date())) })
  } else if (!inMyList(entry)) {
    await window.api.db.upsertLibraryEntry({
      anime_id: animeId, my_status: entry?.progress ? 'watching' : 'plan_to_watch',
      ...(entry ? {} : { progress: 0, source: 'browse' }),
    })
  }
  return sendToServer(animeId)
}

/**
 * Open the "Removed from My List" question (src/components/MyListRemove.tsx, mounted once in Layout).
 * `library`: also take it out of the list (the toggle); false = the caller already changed the entry (Drop, Remove…).
 */
export const askRemove = (animeId: number, library = true) =>
  new Promise<void>(done => { window.dispatchEvent(new CustomEvent('mylist:remove', { detail: { animeId, library, done } })) })

/**
 * Titles taken out of My List without the keep-or-delete question (Up Next's quick remove, bulk edits): downloads that
 * My List started for them stop, files are always kept. Returns how many the server was told to stop.
 */
export async function stopQuietly(ids: number[]): Promise<number> {
  let n = 0
  for (const id of ids) {
    const r = await window.api?.server.listRemove(id).catch(() => null)
    if (r && 'onServer' in r && r.onServer) n++
  }
  if (ids.length) serverChanged()
  return n
}

/**
 * One status change made by hand (title page, one row of the tracker): into My List → the server is asked; out of it
 * → downloads stop (Completed: quietly; Drop / On hold / removed: with the keep-or-delete question). `after` null = removed.
 */
export async function statusChanged(animeId: number, before: MyStatus | null | undefined, after: MyStatus | null | undefined, toast: (m: string) => void): Promise<void> {
  const was = !!before && LISTED.includes(before), is = !!after && LISTED.includes(after)
  if (!was && is) toast(await sendToServer(animeId))
  else if (was && !is) {
    if (after === 'completed') await window.api?.server.listRemove(animeId).then(serverChanged, () => {})
    else await askRemove(animeId, false)
  }
}

export type ListRow = 'continue' | 'ready' | 'downloading' | 'soon' | 'absent' | 'unknown'
/** Which row of the My List page a title goes in (each title in one row: the first that fits). */
export function listRow(a: Pick<AnimeWithEntry, 'airing_status' | 'entry'>, s: ServerStatus | undefined): ListRow {
  if (s?.state === 'present' && s.downloading != null) return 'downloading'
  if (a.airing_status === 'NOT_YET_RELEASED') return 'soon'
  if (a.entry?.my_status === 'watching' && (a.entry.progress ?? 0) > 0) return 'continue'
  if (s?.state === 'error') return 'unknown' // the server did not answer: not "not on the server"
  if (s?.state === 'present' && s.have) return 'ready'
  if (s?.state === 'present') return 'downloading' // on the server's list, nothing there yet
  return 'absent'
}

export type UpcomingFilter = 'all' | 'ta' | 'en'
/**
 * The Coming soon page: English and Tamil lists merged (a movie in both once), only those with a release date from
 * `today` on, by date, grouped by month ("2026-12"). `filter` keeps one language.
 */
export function upcomingByMonth(items: TmdbItem[], filter: UpcomingFilter, today: string): [string, TmdbItem[]][] {
  const seen = new Set<number>(), months = new Map<string, TmdbItem[]>()
  const keep = items.filter(m => m.tmdb_id && m.release_date && m.release_date >= today && (m.original_language === 'ta' || m.original_language === 'en')
    && (filter === 'all' || m.original_language === filter) && !seen.has(m.tmdb_id) && seen.add(m.tmdb_id))
  for (const m of keep.sort((a, b) => a.release_date!.localeCompare(b.release_date!))) {
    const k = m.release_date!.slice(0, 7)
    months.set(k, [...months.get(k) ?? [], m])
  }
  return [...months]
}

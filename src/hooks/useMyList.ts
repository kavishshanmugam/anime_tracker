import { useCallback, useMemo, useState } from 'react'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { addToMyList, askRemove, inMyList, rowMatcher, type ListMatch } from '@/lib/mylist'
import { isSeen, markSeenById, rewatchPatch, takeBefore, undoSeenById, unseenOnly } from '@/lib/seen'
import { dayKey } from '@/lib/stats'

export type { ListMatch }

/** Shared by every page's toggles (one title can be on several shelves at once). */
const inFlight = new Set<string>()

/**
 * The "+ My List / ✓ My List" toggle and "✓ Seen" for title pages and cards. `save` makes the library row of a title
 * that is not saved yet (TMDB ensure, AniList ensureLocal) and returns its id.
 */
export function useMyList() {
  const { entries, refresh, updateEntry } = useLibrary()
  const { toast } = useToast()
  const rowOf = useMemo(() => rowMatcher(entries), [entries])
  const listed = useCallback((m: ListMatch) => inMyList(rowOf(m)?.entry), [rowOf])
  const seen = useCallback((m: ListMatch) => isSeen(rowOf(m)?.entry), [rowOf])
  /** The one filter of every suggestion row: what is seen is left out. */
  const hideSeen = useCallback(<T,>(items: T[], match: (t: T) => ListMatch) => unseenOnly(items, seen, match), [seen])
  // Titles being added / removed right now: their buttons are disabled and a second click does nothing (no double request).
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set())
  const keyOf = (m: ListMatch) => `${m.id ?? ''}|${m.anilistId ?? ''}|${m.malId ?? ''}|${m.type ?? ''}-${m.tmdbId ?? ''}`
  const running = useCallback(async (m: ListMatch, fn: () => Promise<unknown>) => {
    const k = keyOf(m)
    if (inFlight.has(k)) return
    inFlight.add(k); setBusy(new Set(inFlight))
    try { await fn() } finally { inFlight.delete(k); setBusy(new Set(inFlight)) }
  }, [])
  const add = useCallback(async (m: ListMatch, save?: () => Promise<number>) => {
    try {
      const row = rowOf(m), id = row?.id ?? m.id ?? await save?.()
      if (!id) return false
      toast(await addToMyList(id, row?.entry))
      await refresh()
      return true
    } catch { toast('Could not add it to My List'); return false }
  }, [rowOf, refresh, toast])
  const toggle = useCallback((m: ListMatch, save?: () => Promise<number>) => running(m, async () => {
    const row = rowOf(m)
    if (row && inMyList(row.entry)) await askRemove(row.id)
    else await add(m, save)
  }), [rowOf, add, running])

  /** Undo seen: back to what it was when marked (a title only marked seen leaves the library again). */
  const undoSeen = useCallback(async (id: number) => {
    await undoSeenById(id, toast) // back into My List → the server is asked again (statusChanged)
    await refresh()
  }, [refresh, toast])
  /**
   * ✓ Seen: Completed (seenPatch). Off My List with it — downloads stop quietly (statusChanged's Completed path), files
   * stay. A seen title's ✓ Seen undoes it. The toast's Undo puts back exactly what was there.
   */
  const markSeen = useCallback((m: ListMatch, save?: () => Promise<number>) => running(m, async () => {
    try {
      const row = rowOf(m)
      if (row && isSeen(row.entry)) { await undoSeen(row.id); toast('No longer marked as seen'); return }
      const id = row?.id ?? m.id ?? await save?.()
      if (!id) return
      const anime = row ?? await window.api.db.getAnime(id)
      if (!anime) return
      await markSeenById(id, anime, row?.entry ?? await window.api.db.getLibraryEntry(id), dayKey(new Date()), toast)
      await refresh()
      toast('Marked as seen', { undo: () => { undoSeen(id) }, duration: 6000 })
    } catch { toast('Could not mark it as seen') }
  }), [rowOf, running, refresh, undoSeen, toast])
  /** Rewatch: back on My List as Watching from the start; entering My List asks the server for it again (statusChanged → list:add). */
  const rewatch = useCallback((id: number) => running({ id }, async () => {
    await takeBefore(id)
    await updateEntry(id, rewatchPatch(rowOf({ id })?.entry, dayKey(new Date())))
    await refresh()
  }), [rowOf, running, updateEntry, refresh])

  const isBusy = (m: ListMatch) => busy.has(keyOf(m))
  /** PosterCard's My List toggle and ✓ Seen. */
  const cardProps = (m: ListMatch, save?: () => Promise<number>) => ({
    onBookmark: () => { toggle(m, save) }, bookmarked: listed(m), bookmarkBusy: isBusy(m),
    onSeen: () => { markSeen(m, save) }, seen: seen(m),
  })
  return { listed, seen, hideSeen, add, toggle, markSeen, undoSeen, rewatch, cardProps, rowOf, isBusy }
}

import { useCallback, useMemo, useState } from 'react'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { addToMyList, askRemove, inMyList } from '@/lib/mylist'

/** Shared by every page's toggles (one title can be on several shelves at once). */
const inFlight = new Set<string>()

/** How a card names its title: a saved row id, an AniList id, or a TMDB type + id. */
export interface ListMatch { id?: number | null; anilistId?: number | null; malId?: number | null; type?: string | null; tmdbId?: number | null }

/**
 * The "+ My List / ✓ My List" toggle for title pages and cards. `save` makes the library row of a title that is not
 * saved yet (TMDB ensure, AniList ensureLocal) and returns its id.
 */
export function useMyList() {
  const { entries, refresh } = useLibrary()
  const { toast } = useToast()
  const rowOf = useMemo(() => {
    const byId = new Map(entries.map(e => [e.id, e])), byAl = new Map(entries.filter(e => e.anilist_id).map(e => [e.anilist_id, e]))
    const byTmdb = new Map(entries.filter(e => e.tmdb_id).map(e => [`${e.media_type}-${e.tmdb_id}`, e]))
    const byMal = new Map(entries.filter(e => e.mal_id).map(e => [e.mal_id, e])) // MAL imports have no AniList id until fetched
    return (m: ListMatch) => (m.id ? byId.get(m.id) : undefined) ?? (m.anilistId ? byAl.get(m.anilistId) : undefined)
      ?? (m.malId ? byMal.get(m.malId) : undefined) ?? (m.tmdbId ? byTmdb.get(`${m.type}-${m.tmdbId}`) : undefined)
  }, [entries])
  const listed = useCallback((m: ListMatch) => inMyList(rowOf(m)?.entry), [rowOf])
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
  const isBusy = (m: ListMatch) => busy.has(keyOf(m))
  /** PosterCard's onBookmark / bookmarked / bookmarkBusy. */
  const cardProps = (m: ListMatch, save?: () => Promise<number>) => ({ onBookmark: () => { toggle(m, save) }, bookmarked: listed(m), bookmarkBusy: isBusy(m) })
  return { listed, add, toggle, cardProps, rowOf, isBusy }
}

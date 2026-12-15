import { useState, useEffect, useCallback, useRef } from 'react'
import type { Anime, LibraryEntry, TmdbFail, WatchEvent } from '@/types'
import { getAnimeById, mapAniListToAnime } from '@/lib/anilist'
import { detectFranchiseEntries } from '@/lib/sync'
import { animeLookupOrder } from '@/lib/watch'
import { isAnime } from '@/lib/media'
import { statusChanged } from '@/lib/mylist'
import { useToast } from '@/hooks/useToast'
import { useLibrary } from '@/hooks/useLibrary'

/** `param` is the `/anime/:id` route param (see animeLookupOrder). */
export function useAnimeDetail(param: string | undefined) {
  const [anime, setAnime] = useState<Anime | null>(null)
  const [entry, setEntry] = useState<LibraryEntry | null>(null)
  const [events, setEvents] = useState<WatchEvent[]>([])
  const { toast } = useToast()
  const library = useLibrary() // the shared list (My List, cards' ✓) follows changes made here
  const [loading, setLoading] = useState(true)
  /** Why a TMDB title could not be opened (no API key yet, TMDB unreachable, …); null otherwise. */
  const [problem, setProblem] = useState<TmdbFail | null>(null)
  const franchiseScanned = useRef(false)
  const reqRef = useRef(0)
  // The entry as it is now: an Undo run from an older render's toast must compare with this, not with what that render saw.
  const current = useRef(entry)
  current.current = entry

  const refresh = useCallback(async () => {
    if (!window.api) { setLoading(false); return }
    setLoading(true)
    // A slow lookup (a TMDB fetch) must not fill the page after the user has moved on to another title.
    const req = ++reqRef.current
    const stale = () => req !== reqRef.current
    try {
      // `al-<n>` resolves by AniList id only; a plain number is a local row first (see animeLookupOrder).
      let a: Anime | null = null
      let why: TmdbFail | null = null
      for (const step of animeLookupOrder(param)) {
        if (step.by === 'local') a = await window.api.db.getAnime(step.id)
        else if (step.by === 'anilist') a = await window.api.db.getAnimeByAnilistId(step.id)
        else if (step.by === 'tmdb') {
          // The main process returns the saved (media_type, tmdb_id) row, or fetches the title from TMDB and saves it first.
          const r = await window.api.tmdb.ensure(step.type!, step.id)
          if (r.ok) a = await window.api.db.getAnime(r.id)
          else why = r
        } else {
          try {
            const media = await getAnimeById(step.id)
            const mapped = mapAniListToAnime(media)
            const newId = await window.api.db.upsertAnime(mapped)
            a = await window.api.db.getAnime(newId)
          } catch {
            // AniList fetch failed
          }
        }
        if (a) break
      }

      if (stale()) return
      setAnime(a)
      setProblem(a ? null : why)

      if (a) {
        const [e, ev] = await Promise.all([
          window.api.db.getLibraryEntry(a.id),
          window.api.db.getWatchEvents(a.id),
        ])
        if (stale()) return
        setEntry(e)
        setEvents(ev)

        // ponytail: detect franchise entries once per detail view if user has this anime tracked
        if (e && !franchiseScanned.current && a.relations && isAnime(a)) {
          franchiseScanned.current = true
          detectFranchiseEntries(a).catch(() => ({ added: 0, notifications: [] }))
        }
      }
    } catch (e) {
      console.error('Failed to load anime detail:', e)
    } finally {
      if (!stale()) setLoading(false)
    }
  }, [param])

  useEffect(() => { franchiseScanned.current = false; refresh() }, [refresh])

  const updateEntry = useCallback(async (partial: Partial<LibraryEntry>) => {
    if (!anime || !window.api) return
    const before = current.current?.my_status
    setEntry(prev => prev
      ? { ...prev, ...partial }
      : { id: 0, anime_id: anime.id, my_status: 'plan_to_watch', my_score: null, progress: 0, rewatch_count: 0, started_at: null, finished_at: null, last_watched_at: null, notes: null, custom_tags: null, source: 'manual', updated_at: new Date().toISOString(), ...partial }
    )
    await window.api.db.upsertLibraryEntry({ anime_id: anime.id, ...partial })
    if (partial.my_status) library.refresh().catch(() => {})
    if (partial.my_status) await statusChanged(anime.id, before, partial.my_status, toast) // one change by hand: My List and the server follow
  }, [anime, toast, library.refresh])

  const deleteEntry = useCallback(async () => {
    if (!anime || !window.api) return
    const before = current.current?.my_status
    setEntry(null); current.current = null
    await window.api.db.deleteLibraryEntry(anime.id)
    library.refresh().catch(() => {})
    await statusChanged(anime.id, before, null, toast)
  }, [anime, toast, library.refresh])

  /**
   * After a write made by id elsewhere (Seen, its Undo): the shared list reads again, and this page's entry too — only
   * while the page still shows that title.
   */
  const shownId = useRef<number | null>(null)
  shownId.current = anime?.id ?? null
  const reloadEntry = useCallback(async (id: number) => {
    library.refresh().catch(() => {})
    const e = await window.api.db.getLibraryEntry(id)
    if (shownId.current === id) setEntry(e)
  }, [library.refresh])

  return { anime, entry, events, loading, problem, updateEntry, deleteEntry, refresh, reloadEntry }
}

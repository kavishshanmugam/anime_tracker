import { useState, useEffect, useCallback, useRef, createContext, useContext, createElement, useSyncExternalStore } from 'react'
import type { Anime, LibraryEntry } from '@/types'
import { checkLocal, localSet, onServerChanged, subscribeLocal } from '@/lib/server'
import { statusChanged } from '@/lib/mylist'
import { useToast } from '@/hooks/useToast'

type AnimeWithEntry = Anime & { entry: LibraryEntry }

interface LibraryContextValue {
  entries: AnimeWithEntry[]
  loading: boolean
  refresh: () => Promise<void>
  updateEntry: (animeId: number, partial: Partial<LibraryEntry>) => Promise<void>
  deleteEntry: (animeId: number) => Promise<void>
}

const LibraryContext = createContext<LibraryContextValue | null>(null)

// ponytail: single provider, all consumers share one fetch
export function LibraryProvider({ children }: { children: React.ReactNode }) {
  const [entries, setEntries] = useState<AnimeWithEntry[]>([])
  const [loading, setLoading] = useState(true)
  const { toast } = useToast()
  const current = useRef(entries)
  current.current = entries

  // Counts optimistic edits, so a reload that was already in flight can't put the old rows back over one.
  const writes = useRef(0)

  const refresh = useCallback(async () => {
    if (!window.api) { setLoading(false); return }
    try {
      let data: AnimeWithEntry[], seq: number
      // An edit made while we were reading: read again (the new read is queued behind that edit's write).
      do { seq = writes.current; data = await window.api.db.getLibrary() } while (seq !== writes.current)
      data.sort((a, b) => {
        const aDate = a.entry.last_watched_at ?? ''
        const bDate = b.entry.last_watched_at ?? ''
        return bDate.localeCompare(aDate)
      })
      setEntries(data)
    } catch (e) {
      console.error('Failed to load library:', e)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  // Which titles can be played from the home server (nothing is asked unless Jellyfin is set up). When the answer
  // changes this provider renders again, and with it every screen that shows a Watch button.
  useSyncExternalStore(subscribeLocal, localSet)
  const ids = entries.map(e => e.id).join()
  useEffect(() => {
    const list = ids ? ids.split(',').map(Number) : []
    checkLocal(list)
    const offChanged = onServerChanged(() => { checkLocal(list, true) })
    // Emptied = the server settings changed (address, key, who is watching): ask again. An answer that really is empty is remembered, so this does not loop.
    const offReset = subscribeLocal(() => { if (!localSet().size) checkLocal(list) })
    return () => { offChanged(); offReset() }
  }, [ids])

  const updateEntry = useCallback(async (animeId: number, partial: Partial<LibraryEntry>) => {
    const before = current.current.find(e => e.entry.anime_id === animeId)?.entry.my_status
    writes.current++
    setEntries(prev => prev.map(e =>
      e.entry.anime_id === animeId ? { ...e, entry: { ...e.entry, ...partial } } : e
    ))
    if (window.api) {
      await window.api.db.upsertLibraryEntry({ anime_id: animeId, ...partial })
      if (partial.my_status) statusChanged(animeId, before, partial.my_status, toast) // one change by hand: My List and the server follow
    }
  }, [toast])

  const deleteEntry = useCallback(async (animeId: number) => {
    let prev: AnimeWithEntry[] = []
    const before = current.current.find(e => e.entry.anime_id === animeId)?.entry.my_status
    writes.current++
    setEntries(current => { prev = current; return current.filter(e => e.entry.anime_id !== animeId) })
    if (window.api) {
      try {
        await window.api.db.deleteLibraryEntry(animeId)
        statusChanged(animeId, before, null, toast)
      } catch {
        setEntries(prev)
      }
    }
  }, [toast])

  const value = { entries, loading, refresh, updateEntry, deleteEntry }

  return createElement(LibraryContext.Provider, { value }, children)
}

export function useLibrary(): LibraryContextValue {
  const ctx = useContext(LibraryContext)
  if (!ctx) throw new Error('useLibrary must be used within LibraryProvider')
  return ctx
}

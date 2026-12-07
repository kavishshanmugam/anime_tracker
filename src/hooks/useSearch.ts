import { useState, useEffect, useRef, useCallback } from 'react'
import type { Anime } from '@/types'
import { searchAnime, mapAniListToAnime } from '@/lib/anilist'
import { tmdbHasKey } from '@/lib/media'

export function useSearch() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Anime[]>([])
  const [loading, setLoading] = useState(false)
  const debounceRef = useRef<ReturnType<typeof setTimeout>>()
  const reqRef = useRef(0)

  const search = useCallback(async (q: string) => {
    if (!q.trim()) {
      setResults([])
      setLoading(false)
      return
    }

    setLoading(true)
    const id = ++reqRef.current // an older query's answer never replaces a newer one's
    try {
      // Local DB, AniList and TMDB side by side; a source that fails just contributes nothing.
      const [local, remote, tmdb] = await Promise.all([
        window.api ? window.api.db.search(q) as Promise<Anime[]> : [],
        searchAnime(q).then(list => list.map((m): Anime => ({
          id: 0, // ponytail: id=0 signals unsaved; consumer should upsert before using
          ...mapAniListToAnime(m),
          updated_at: new Date().toISOString(),
        })), (): Anime[] => []),
        // Movies and TV shows: not asked at all without a key.
        tmdbHasKey().then(has => has ? window.api.tmdb.search(q).then(r => r.ok ? r.items.slice(0, 8) : []) : []).catch((): Anime[] => []),
      ])
      if (id !== reqRef.current) return

      // Deduplicate: prefer local entries (they have real IDs)
      const seen = new Set(local.map(a => a.anilist_id).filter(Boolean))
      const seenTmdb = new Set(local.filter(a => a.tmdb_id).map(a => `${a.media_type}-${a.tmdb_id}`))
      const deduped = [
        ...local,
        ...remote.filter(a => a.anilist_id && !seen.has(a.anilist_id)),
        ...tmdb.filter(a => !seenTmdb.has(`${a.media_type}-${a.tmdb_id}`)),
      ]

      setResults(deduped)
    } catch {
      if (id === reqRef.current) setResults([])
    } finally {
      if (id === reqRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (!query.trim()) {
      reqRef.current++ // a search still on its way is for a query that is gone
      setResults([])
      setLoading(false)
      return
    }
    setLoading(true)
    debounceRef.current = setTimeout(() => search(query), 300)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [query, search])

  return { query, setQuery, results, loading }
}

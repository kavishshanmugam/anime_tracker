import { useState, useEffect, useRef, useCallback } from 'react'
import type { Anime } from '@/types'
import { searchAnime, mapAniListToAnime } from '@/lib/anilist'
import { tmdbHasKey } from '@/lib/media'

export function useSearch() {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Anime[]>([])
  const [loading, setLoading] = useState(false)
  /** Movie / TV results are still on their way (the first results are already shown): too early to say "nothing found". */
  const [more, setMore] = useState(false)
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
      // Movies and TV shows: not asked at all without a key. Started now, added when it answers (it can take up to its 10 s time limit).
      const tmdbLater: Promise<Anime[]> = tmdbHasKey().then(has => has ? window.api.tmdb.search(q).then(r => r.ok ? r.items.slice(0, 8) : []) : []).catch((): Anime[] => [])
      const [local, remote] = await Promise.all([
        window.api ? window.api.db.search(q) as Promise<Anime[]> : [],
        searchAnime(q).then(list => list.map((m): Anime => ({
          id: 0, // ponytail: id=0 signals unsaved; consumer should upsert before using
          ...mapAniListToAnime(m),
          updated_at: new Date().toISOString(),
        })), (): Anime[] => []),
      ])
      if (id !== reqRef.current) return

      // Deduplicate: prefer local entries (they have real IDs)
      const seen = new Set(local.map(a => a.anilist_id).filter(Boolean))
      const seenTmdb = new Set(local.filter(a => a.tmdb_id).map(a => `${a.media_type}-${a.tmdb_id}`))
      const deduped = [...local, ...remote.filter(a => a.anilist_id && !seen.has(a.anilist_id))]
      setResults(deduped)
      setMore(true)
      setLoading(false) // local + AniList are shown without waiting for TMDB

      const tmdb = (await tmdbLater).filter(a => !seenTmdb.has(`${a.media_type}-${a.tmdb_id}`))
      if (id === reqRef.current && tmdb.length) setResults([...deduped, ...tmdb])
    } catch {
      if (id === reqRef.current) setResults([])
    } finally {
      if (id === reqRef.current) { setLoading(false); setMore(false) }
    }
  }, [])

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    if (!query.trim()) {
      reqRef.current++ // a search still on its way is for a query that is gone
      setResults([])
      setLoading(false)
      setMore(false)
      return
    }
    setLoading(true)
    setMore(false)
    debounceRef.current = setTimeout(() => search(query), 300)
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current) }
  }, [query, search])

  return { query, setQuery, results, loading, more }
}

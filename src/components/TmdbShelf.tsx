import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Shelf from './Shelf'
import PosterCard from './PosterCard'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { MEDIA_LABEL, mediaTypeOf } from '@/lib/media'
import { serverConfig } from '@/lib/server'
import { tmdbPath } from '@/lib/watch'
import type { TmdbFail, TmdbItem, TmdbList } from '@/types'

// One answer per list for the session, so going back to a tab is instant.
const cache = new Map<string, TmdbItem[]>()
const keyOf = (m: TmdbItem) => `${m.media_type}-${m.tmdb_id}`
const when = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** The title page of a TMDB list entry (saved row or not yet saved). */
export const openTmdb = (navigate: (to: string) => void, m: TmdbItem) => navigate(m.id ? `/anime/${m.id}` : tmdbPath(m.media_type as 'movie' | 'tv', m.tmdb_id!))

/**
 * "Get it when it's out": saves the movie, then asks Radarr to watch for it (minimum availability "released"), so it
 * downloads by itself on release and a notification says when it is ready. Returns the message to show.
 */
export async function getWhenOut(m: Pick<TmdbItem, 'tmdb_id' | 'title'>): Promise<string> {
  const saved = await window.api.tmdb.ensure('movie', m.tmdb_id!)
  if (!saved.ok) return saved.message
  const r = await window.api.server.request(saved.id, { via: 'upcoming' })
  return r.message
}

/**
 * A row of movies / TV shows from one TMDB list. Renders nothing when the list is empty or cannot be had (no key: the
 * page says so once). `upcoming`: each movie gets "Get it when it's out" (when Radarr is set up) and its release date.
 */
export default function TmdbShelf({ title, subtitle, list, cacheKey, viewAll, upcoming, skip }: {
  title: string; subtitle?: string; list: () => Promise<TmdbList | TmdbFail>; cacheKey: string; viewAll?: string; upcoming?: boolean
  /** Leave these out (e.g. titles already finished). */
  skip?: (m: TmdbItem) => boolean
}) {
  const navigate = useNavigate()
  const { toast } = useToast()
  const { entries, refresh } = useLibrary()
  const [items, setItems] = useState<TmdbItem[]>(cache.get(cacheKey) ?? [])
  const [radarr, setRadarr] = useState(false)
  const [asked, setAsked] = useState<Set<number>>(new Set())

  useEffect(() => {
    if (cache.has(cacheKey)) { setItems(cache.get(cacheKey)!); return }
    let alive = true
    list().then(r => { if (r.ok) { cache.set(cacheKey, r.items); if (alive) setItems(r.items) } }).catch(() => {})
    return () => { alive = false }
  }, [cacheKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (upcoming) serverConfig().then(c => setRadarr(!!c?.radarr?.profile)) }, [upcoming])

  const mine = useMemo(() => new Set(entries.filter(e => e.tmdb_id).map(e => `${e.media_type}-${e.tmdb_id}`)), [entries])
  const add = async (m: TmdbItem) => {
    try {
      const r = await window.api.tmdb.ensure(m.media_type as 'movie' | 'tv', m.tmdb_id!)
      if (!r.ok) { toast(r.message); return }
      await window.api.db.upsertLibraryEntry({ anime_id: r.id, my_status: 'plan_to_watch', progress: 0, source: 'browse' })
      await refresh()
      toast(`Added "${m.title}" to your watchlist`)
    } catch { toast('Failed to add') }
  }
  const getIt = async (m: TmdbItem) => {
    setAsked(a => new Set(a).add(m.tmdb_id!))
    try { toast(await getWhenOut(m)) } catch { toast('Could not reach Radarr') }
  }

  const shown = items.filter(m => !skip?.(m))
  if (!shown.length) return null
  return (
    <Shelf title={title} subtitle={subtitle} viewAll={viewAll}>
      {shown.map(m => (
        <div key={keyOf(m)} className="w-[170px] shrink-0 lg:w-[190px]">
          <PosterCard
            title={m.title} cover={m.cover_url} synopsis={m.synopsis}
            meta={[MEDIA_LABEL[mediaTypeOf(m)], m.season_year ? String(m.season_year) : '', m.mean_score ? `★ ${m.mean_score}%` : '']}
            subtitle={mine.has(keyOf(m)) ? <span className="text-accent">In your lists</span> : upcoming && m.release_date ? `Out ${when(m.release_date)}` : m.season_year ?? undefined}
            onClick={() => openTmdb(navigate, m)}
            onBookmark={mine.has(keyOf(m)) ? undefined : () => add(m)}
            bookmarked={mine.has(keyOf(m))}
          />
          {upcoming && radarr && m.media_type === 'movie' && (
            <button onClick={() => getIt(m)} disabled={asked.has(m.tmdb_id!)}
              className="mt-1.5 w-full rounded-[4px] border border-accent/50 px-2 py-1 text-xs font-semibold text-accent hover:bg-accent/10 disabled:opacity-60">
              {asked.has(m.tmdb_id!) ? 'Asked for' : "Get it when it's out"}
            </button>
          )}
        </div>
      ))}
    </Shelf>
  )
}

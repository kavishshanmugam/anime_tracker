import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import Shelf from './Shelf'
import PosterCard from './PosterCard'
import { useLibrary } from '@/hooks/useLibrary'
import { useMyList } from '@/hooks/useMyList'
import { MEDIA_LABEL, mediaTypeOf } from '@/lib/media'
import { tmdbPath } from '@/lib/watch'
import type { TmdbFail, TmdbItem, TmdbList } from '@/types'

// One answer per list for the session, so going back to a tab is instant.
const cache = new Map<string, TmdbItem[]>()
const keyOf = (m: TmdbItem) => `${m.media_type}-${m.tmdb_id}`
const when = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })

/** The title page of a TMDB list entry (saved row or not yet saved). */
export const openTmdb = (navigate: (to: string) => void, m: TmdbItem) => navigate(m.id ? `/anime/${m.id}` : tmdbPath(m.media_type as 'movie' | 'tv', m.tmdb_id!))

/** Saves a TMDB list entry as a row (My List's `save`); throws with TMDB's message when it cannot be. */
export async function saveTmdb(m: Pick<TmdbItem, 'media_type' | 'tmdb_id'>): Promise<number> {
  const r = await window.api.tmdb.ensure(m.media_type as 'movie' | 'tv', m.tmdb_id!)
  if (!r.ok) throw new Error(r.message)
  return r.id
}
/** A TMDB list entry as My List matches it. */
export const tmdbMatch = (m: TmdbItem) => ({ id: m.id || null, type: m.media_type, tmdbId: m.tmdb_id })

/**
 * A row of movies / TV shows from one TMDB list. Renders nothing when the list is empty or cannot be had (no key: the
 * page says so once). Each card has the My List toggle (adding asks the home server for it). `upcoming`: each movie
 * shows its release date and a "+ My List" button under it = get it when it's out (Radarr downloads it on release).
 */
export default function TmdbShelf({ title, subtitle, list, cacheKey, viewAll, upcoming, skip }: {
  title: string; subtitle?: string; list: () => Promise<TmdbList | TmdbFail>; cacheKey: string; viewAll?: string; upcoming?: boolean
  /** Leave these out (e.g. titles already finished). */
  skip?: (m: TmdbItem) => boolean
}) {
  const navigate = useNavigate()
  const { entries } = useLibrary()
  const myList = useMyList()
  const [items, setItems] = useState<TmdbItem[]>(cache.get(cacheKey) ?? [])

  useEffect(() => {
    if (cache.has(cacheKey)) { setItems(cache.get(cacheKey)!); return }
    let alive = true
    list().then(r => { if (r.ok) { cache.set(cacheKey, r.items); if (alive) setItems(r.items) } }).catch(() => {})
    return () => { alive = false }
  }, [cacheKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const mine = useMemo(() => new Set(entries.filter(e => e.tmdb_id).map(e => `${e.media_type}-${e.tmdb_id}`)), [entries])

  const shown = items.filter(m => !skip?.(m))
  if (!shown.length) return null
  return (
    <Shelf title={title} subtitle={subtitle} viewAll={viewAll}>
      {shown.map(m => (
        <div key={keyOf(m)} className="w-[170px] shrink-0 lg:w-[190px]">
          <PosterCard
            title={m.title} cover={m.cover_url} synopsis={m.synopsis}
            meta={[MEDIA_LABEL[mediaTypeOf(m)], m.season_year ? String(m.season_year) : '', m.mean_score ? `★ ${m.mean_score}%` : '']}
            subtitle={upcoming && m.release_date ? `Out ${when(m.release_date)}` : myList.listed(tmdbMatch(m)) ? <span className="text-accent">In My List</span> : mine.has(keyOf(m)) ? <span className="text-accent">In your lists</span> : m.season_year ?? undefined}
            onClick={() => openTmdb(navigate, m)}
            {...myList.cardProps(tmdbMatch(m), () => saveTmdb(m))}
          />
          {upcoming && m.media_type === 'movie' && <UpcomingButton m={m} />}
        </div>
      ))}
    </Shelf>
  )
}

/** Under a "coming soon" movie: "+ My List" = get it when it's out (Radarr downloads it on release; a notification says when it is ready). */
export function UpcomingButton({ m }: { m: TmdbItem }) {
  const myList = useMyList(), on = myList.listed(tmdbMatch(m))
  return (
    <button onClick={() => { myList.toggle(tmdbMatch(m), () => saveTmdb(m)) }} aria-pressed={on} disabled={myList.isBusy(tmdbMatch(m))}
      title={on ? 'In My List — click to remove' : "Add to My List: it downloads by itself when it's out"}
      className={`mt-1.5 w-full rounded-[4px] border px-2 py-1 text-xs font-semibold disabled:opacity-50 ${on ? 'border-accent bg-accent/15 text-accent' : 'border-accent/50 text-accent hover:bg-accent/10'}`}>
      {on ? '✓ My List' : '+ My List'}
    </button>
  )
}

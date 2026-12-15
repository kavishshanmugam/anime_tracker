import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { TmdbCard, SkeletonRow, useOnServer } from '@/components/TmdbShelf'
import { useFranchiseArt } from '@/components/FranchiseTiles'
import { franchiseOf, mergeItems, sortCollection, type CollectionFilter, type CollectionSort, type Franchise } from '@/lib/collections'
import type { TmdbItem } from '@/types'
import TmdbSetup from '@/components/TmdbSetup'
import { tmdbHasKey } from '@/lib/media'

const chip = (on: boolean) => `rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${on ? 'bg-accent text-white' : 'bg-bg-1 text-text-2 ring-1 ring-border hover:text-text-1'}`

interface Loaded { items: TmdbItem[]; page: number; hasNext: boolean; total: { movie: number; tv: number } | null; failed: boolean }
// What was loaded per franchise · order · filter, for the session (going back to a page keeps what was scrolled in).
const loadedCache = new Map<string, Loaded>()
const inFlight = new Set<string>()

/**
 * A franchise's titles, page by page: page 1 (the complete sources whole, the first page of the big company / keyword
 * lists), then `more()` adds the next page, merged and de-duplicated. TMDB is asked in the page's order (story order
 * asks for popularity) and only for movies or shows when filtered, so what has arrived is already the right part.
 */
function useCollection(f: Franchise | undefined, sort: CollectionSort, filter: CollectionFilter) {
  const order = sort === 'story' ? 'popular' : sort
  const key = `${f?.slug}|${order}|${filter}`
  const [state, setState] = useState<Loaded | null>(loadedCache.get(key) ?? null)
  const current = useRef(key)
  current.current = key
  const load = async (page: number) => {
    const k = key
    if (!f || inFlight.has(k)) return
    inFlight.add(k)
    try {
      const r = await window.api.tmdb.collection(f.sources, page, order, filter).catch(() => null)
      const prev = page === 1 ? null : loadedCache.get(k)
      const next: Loaded = r?.ok
        ? { items: mergeItems(prev?.items ?? [], r.items), page, hasNext: r.hasNext, total: prev?.total ?? r.total ?? null, failed: false }
        : { items: prev?.items ?? [], page: prev?.page ?? 0, hasNext: false, total: prev?.total ?? null, failed: true }
      loadedCache.set(k, next)
      if (current.current === k) setState(next)
    } finally { inFlight.delete(k) }
  }
  useEffect(() => { const c = loadedCache.get(key); setState(c ?? null); if (!c) load(1) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return { state, more: () => { if (state?.hasNext) load(state.page + 1) } }
}

/** A franchise's page (/collection/:slug): banner, then its films and shows, sortable and filterable, loaded as you scroll. */
export default function CollectionPage() {
  const { slug } = useParams()
  return <Collection key={slug} slug={slug} /> // another franchise starts with its own order and filter
}

function Collection({ slug }: { slug: string | undefined }) {
  const f = franchiseOf(slug)
  const art = useFranchiseArt().get(f?.art ?? '')
  const onServer = useOnServer()
  const [sort, setSort] = useState<CollectionSort>(f?.story ? 'story' : 'release')
  const [filter, setFilter] = useState<CollectionFilter>('')
  const { state, more } = useCollection(f, sort, filter)
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  useEffect(() => { tmdbHasKey().then(setHasKey) }, [])
  const items = state?.items ?? null
  const shown = useMemo(() => sortCollection(items ?? [], sort, filter, f?.story), [items, sort, filter, f])
  // Infinite scroll: the next page when the end of the grid comes near (the Load more button does the same by hand).
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = end.current
    if (!el || !state?.hasNext) return
    const io = new IntersectionObserver(e => { if (e[0].isIntersecting) more() }, { rootMargin: '800px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [state]) // eslint-disable-line react-hooks/exhaustive-deps
  // Story order needs the whole list to be right (only Marvel's is paged: ~7 pages), so it loads on by itself.
  useEffect(() => { if (sort === 'story' && state?.hasNext) more() }, [sort, state]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!f) return <Navigate to="/" replace />
  const total = state?.total, count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

  return (
    <div className="pb-16">
      <div data-theme="dark" className="relative h-[46vh] min-h-[320px] max-h-[520px] w-full overflow-hidden">
        {art?.banner_url ? <img src={art.banner_url} alt="" className="h-full w-full object-cover" /> : <div className="skeleton-shimmer h-full w-full" />}
        <div className="absolute inset-0 bg-gradient-to-t from-bg-0 via-bg-0/40 to-bg-0/30" />
        <div className="absolute inset-0 bg-gradient-to-r from-bg-0/80 via-transparent to-transparent" />
        <div className="absolute inset-x-0 bottom-8 px-4 lg:px-10">
          <p className="text-xs font-bold uppercase tracking-[0.25em] text-accent">Collection</p>
          <h1 className="mt-1 font-display text-4xl font-black uppercase tracking-[0.06em] text-white drop-shadow-lg lg:text-6xl">{f.name}</h1>
          <p className="mt-2 text-sm text-white/80">{[f.blurb, total?.movie ? count(total.movie, 'movie') : '', total?.tv ? count(total.tv, 'show') : ''].filter(Boolean).join(' · ')}</p>
        </div>
      </div>

      {hasKey === false ? (
        // Without a TMDB key nothing here can load: the setup prompt instead of order chips and an empty grid.
        <div className="relative z-10 mt-2 space-y-3 px-4 lg:px-10">
          <TmdbSetup className="!text-text-2" />
          <Link to="/settings?tab=accounts" className="inline-block rounded-[4px] bg-accent px-5 py-2 text-sm font-semibold text-white hover:bg-accent-hover">Open Settings → Accounts</Link>
        </div>
      ) : (
      <div className="relative z-10 mt-2 space-y-6 px-4 lg:px-10">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex flex-wrap gap-2" role="group" aria-label="Order">
            <button className={chip(sort === 'release')} aria-pressed={sort === 'release'} onClick={() => setSort('release')}>Release order</button>
            {f.story && <button className={chip(sort === 'story')} aria-pressed={sort === 'story'} onClick={() => setSort('story')}>Story order</button>}
            <button className={chip(sort === 'newest')} aria-pressed={sort === 'newest'} onClick={() => setSort('newest')}>Newest</button>
          </div>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
            {([['', 'All'], ['movie', 'Movies'], ['tv', 'Shows']] as [CollectionFilter, string][]).map(([v, label]) => (
              <button key={v} className={chip(filter === v)} aria-pressed={filter === v} onClick={() => setFilter(v)}>{label}</button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
          {shown.map(m => <TmdbCard key={`${m.media_type}-${m.tmdb_id}`} m={m} onServer={onServer(m.media_type, m.tmdb_id)} width="w-full" />)}
          {(items === null || state?.hasNext) && <SkeletonRow n={items === null ? 14 : 7} width="w-full" />}
        </div>
        <div ref={end} className="flex justify-center">
          {state?.hasNext && <button onClick={more} className="rounded-full bg-bg-1 px-6 py-2 text-sm font-semibold text-text-1 ring-1 ring-border hover:ring-accent">Load more</button>}
          {state && !state.hasNext && !state.failed && shown.length > 0 && <p className="text-xs text-text-3">That's all {shown.length} TMDB lists here.</p>}
        </div>
        {state?.failed && <p className="text-sm text-text-3">{items?.length ? 'More could not be loaded from TMDB just now.' : 'Nothing could be loaded from TMDB just now (is a TMDB key set in Settings?).'}</p>}
        {state && !state.failed && !items?.length && <p className="text-sm text-text-3">Nothing here{filter ? ` as ${filter === 'tv' ? 'shows' : 'movies'}` : ''}.</p>}
        <p className="text-[11px] text-text-3">Data and pictures from TMDB. Names are used to describe the films; Home Media is not affiliated with their owners.</p>
      </div>
      )}
    </div>
  )
}

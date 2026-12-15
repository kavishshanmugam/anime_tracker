import { useEffect, useState } from 'react'
import { previewOf } from '@/components/CardPreview'
import { Link, useNavigate } from 'react-router-dom'
import PosterCard from '@/components/PosterCard'
import TmdbSetup from '@/components/TmdbSetup'
import { SkeletonGrid } from '@/components/Skeleton'
import { UpcomingButton, openTmdb, saveTmdb, tmdbMatch } from '@/components/TmdbShelf'
import { useMyList } from '@/hooks/useMyList'
import { upcomingByMonth, type UpcomingFilter } from '@/lib/mylist'
import { dayKey } from '@/lib/stats'
import type { TmdbFail, TmdbItem } from '@/types'

const PAGES = 3
const CHIPS: [UpcomingFilter, string][] = [['all', 'All'], ['ta', 'Tamil'], ['en', 'English']]
let cache: TmdbItem[] | null = null

/**
 * Movies → Coming soon: upcoming Tamil and English movies from TMDB (a few pages of each), by release date, grouped by
 * month. "+ My List" = get it when it's out: Radarr downloads it on release and a notification says when it is ready.
 */
export default function ComingSoon() {
  const navigate = useNavigate()
  const myList = useMyList()
  const [items, setItems] = useState<TmdbItem[] | null>(cache)
  const [problem, setProblem] = useState<TmdbFail | null>(null)
  const [filter, setFilter] = useState<UpcomingFilter>('all')

  useEffect(() => {
    if (cache) return
    let live = true
    const pages = Array.from({ length: PAGES }, (_, i) => i + 1)
    // ponytail: English = TMDB's upcoming list (every language) kept to English; a few pages, no paging past them.
    Promise.all([...pages.map(p => window.api.tmdb.browse('upcoming', 'movie', p)), ...pages.map(p => window.api.tmdb.tamil('upcoming', p))])
      .then(rs => {
        const fail = rs.find(r => !r.ok) as TmdbFail | undefined
        const all = rs.flatMap(r => r.ok ? r.items : [])
        if (!all.length && fail) { if (live) setProblem(fail); return }
        cache = all
        if (live) setItems(all)
      })
      .catch(() => { if (live) setItems([]) })
    return () => { live = false }
  }, [])

  const months = items ? upcomingByMonth(myList.hideSeen(items, tmdbMatch), filter, dayKey(new Date())) : []
  return (
    <div className="space-y-6 pb-16">
      <div className="flex flex-wrap items-end gap-4">
        <h1 className="font-display text-3xl font-black text-text-1">Coming soon</h1>
        <Link to="/movies" className="pb-1 text-sm font-semibold text-accent hover:underline">‹ Movies</Link>
      </div>
      <p className="text-sm text-text-3">Upcoming Tamil and English movies. + My List gets it when it's out: your home server downloads it on release.</p>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Language">
        {CHIPS.map(([k, label]) => (
          <button key={k} onClick={() => setFilter(k)} aria-pressed={filter === k}
            className={`rounded-full border px-3 py-1 text-sm font-semibold ${filter === k ? 'border-accent bg-accent text-white' : 'border-border bg-bg-1 text-text-2 hover:text-text-1'}`}>{label}</button>
        ))}
      </div>
      {problem ? <TmdbSetup problem={problem} />
        : !items ? <SkeletonGrid count={12} />
        : !months.length ? <p className="text-sm text-text-3">No upcoming movies found.</p>
        : months.map(([month, list]) => (
          <section key={month} className="space-y-3">
            <h2 className="font-display text-xl font-bold text-text-1">{new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
            <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
              {list.map(m => (
                <div key={m.tmdb_id}>
                  <PosterCard title={m.title} cover={m.cover_url} backdrop={m.banner_url} synopsis={m.synopsis} preview={previewOf(m)}
                    meta={[m.original_language === 'ta' ? 'Tamil' : 'English', m.release_date ?? '']}
                    subtitle={`Out ${new Date(`${m.release_date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} · ${m.original_language === 'ta' ? 'Tamil' : 'English'}`}
                    onClick={() => openTmdb(navigate, m)}
                    {...myList.cardProps(tmdbMatch(m), () => saveTmdb(m))} />
                  <UpcomingButton m={m} />
                </div>
              ))}
            </div>
          </section>
        ))}
      <p className="text-[11px] text-text-3">Movie data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
    </div>
  )
}

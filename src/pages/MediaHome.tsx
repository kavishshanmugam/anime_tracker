import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import TmdbShelf from '@/components/TmdbShelf'
import ReadyShelf from '@/components/ReadyShelf'
import TmdbSetup from '@/components/TmdbSetup'
import { TMDB_GENRES, tmdbHasKey } from '@/lib/media'

/**
 * The Movies and TV tabs: rows from TMDB (trending, new, coming soon, Tamil, one genre at a time) and what arrived on
 * the home server. Each row is one list (TmdbShelf); "Browse all" leads to the full, filterable grid.
 */
export default function MediaHome({ type }: { type: 'movie' | 'tv' }) {
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const genres = TMDB_GENRES[type]
  const [genre, setGenre] = useState(genres[0][0])
  useEffect(() => { tmdbHasKey().then(setHasKey) }, [])
  const movie = type === 'movie', label = movie ? 'Movies' : 'TV'
  const browse = (kind: 'trending' | 'popular' | 'new' | 'upcoming') => () => window.api.tmdb.browse(kind, type)

  return (
    <div className="-mx-4 space-y-10 pb-16 lg:-mx-10">
      <div className="flex flex-wrap items-end gap-4 px-4 lg:px-10">
        <h1 className="font-display text-3xl font-black text-text-1">{label}</h1>
        <Link to={`/browse?type=${type}`} className="pb-1 text-sm font-semibold text-accent hover:underline">Browse all {movie ? 'movies' : 'TV shows'} ›</Link>
        {movie && <Link to="/movies/coming-soon" className="pb-1 text-sm font-semibold text-accent hover:underline">Coming soon (Tamil & English) ›</Link>}
      </div>
      {hasKey === false && <TmdbSetup className="px-4 lg:px-10" />}

      <ReadyShelf title="Ready on your server" only={movie ? 'movie' : 'series'} />
      {hasKey && (<>
        <TmdbShelf title="Trending this week" cacheKey={`${type}-trending`} list={() => window.api.tmdb.browse('trending', type)} />
        <TmdbShelf title={movie ? 'New releases' : 'New episodes this week'} subtitle={movie ? 'In cinemas now' : 'Shows with an episode out this week'} cacheKey={`${type}-new`} list={browse('new')} />
        {movie && <TmdbShelf title="Coming soon" subtitle="Ask for it now: it downloads by itself on release" cacheKey="movie-upcoming" list={browse('upcoming')} upcoming viewAll="/movies/coming-soon" />}
        {movie ? (<>
          <TmdbShelf title="New Tamil releases" cacheKey="tamil-new" list={() => window.api.tmdb.tamil('new')} viewAll="/browse?type=tamil" />
          <TmdbShelf title="Tamil — coming soon in cinemas" cacheKey="tamil-upcoming" list={() => window.api.tmdb.tamil('upcoming')} upcoming />
        </>) : <TmdbShelf title="Popular Tamil TV" cacheKey="tamil-tv" list={() => window.api.tmdb.tamil('tv')} viewAll="/browse?type=tamil" />}
        <TmdbShelf title={movie ? 'Popular movies' : 'Popular shows'} cacheKey={`${type}-popular`} list={browse('popular')} />

        <section className="space-y-3">
          <div className="flex flex-wrap gap-2 px-4 lg:px-10" role="group" aria-label="Genre">
            {genres.map(([id, name]) => (
              <button key={id} onClick={() => setGenre(id)} aria-pressed={genre === id}
                className={`rounded-full border px-3 py-1 text-sm font-semibold ${genre === id ? 'border-accent bg-accent text-white' : 'border-border bg-bg-1 text-text-2 hover:text-text-1'}`}>{name}</button>
            ))}
          </div>
          <TmdbShelf key={genre} title={genres.find(g => g[0] === genre)![1]} subtitle="Most popular in this genre" cacheKey={`${type}-genre-${genre}`} list={() => window.api.tmdb.browse('genre', type, 1, genre)} />
        </section>
        <p className="px-4 text-[11px] text-text-3 lg:px-10">Movie and TV data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
      </>)}
    </div>
  )
}

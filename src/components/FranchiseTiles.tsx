import { Link } from 'react-router-dom'
import { useTmdbList } from './TmdbShelf'
import { FRANCHISES, keyOfItem } from '@/lib/collections'
import type { TmdbItem } from '@/types'

/** The tiles' pictures: each franchise's key title (one request per title, cached like any TMDB list). */
export function useFranchiseArt(): Map<string, TmdbItem> {
  const items = useTmdbList('franchise-art', () => window.api.tmdb.collection([{ kind: 'ids', ids: FRANCHISES.map(f => f.art) }]))
  return new Map((items ?? []).map(m => [keyOfItem(m), m]))
}

/**
 * Big franchise tiles (Marvel, Star Wars, Pixar …, and the Tamil ones) under the Home and Movies heroes. Each opens
 * its collection page. The picture is a TMDB backdrop and the name is set in the app's own type (no official logos).
 */
export default function FranchiseTiles({ className = '' }: { className?: string }) {
  const art = useFranchiseArt()
  return (
    <section className={`px-4 lg:px-10 ${className}`} aria-label="Franchises">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 lg:gap-4 xl:grid-cols-6">
        {FRANCHISES.map(f => {
          const banner = art.get(f.art)?.banner_url?.replace('/t/p/w1280/', '/t/p/w780/')
          return (
            <Link key={f.slug} to={`/collection/${f.slug}`} title={f.blurb}
              className="group/tile relative block aspect-video overflow-hidden rounded-xl bg-bg-2 shadow-[0_6px_18px_rgba(0,0,0,.35)] ring-1 ring-white/10 transition-[transform,box-shadow] duration-300 ease-out hover:-translate-y-1 hover:scale-[1.04] hover:shadow-[0_16px_36px_rgb(var(--accent)/0.35)] hover:ring-2 hover:ring-accent/70 focus-visible:-translate-y-1 focus-visible:scale-[1.04] focus-visible:ring-2 focus-visible:ring-accent focus:outline-none"
              data-theme="dark">
              {banner ? <img src={banner} alt="" loading="lazy" className="absolute inset-0 h-full w-full object-cover opacity-0 transition-[opacity,transform] duration-500 group-hover/tile:scale-110" onLoad={e => e.currentTarget.classList.remove('opacity-0')} />
                : <div className="skeleton-shimmer absolute inset-0" />}
              <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/35 to-black/10" />
              <span className="absolute inset-x-0 bottom-0 p-3 text-center font-display text-base font-black uppercase leading-tight tracking-[0.12em] text-white drop-shadow-[0_2px_6px_rgba(0,0,0,.8)] lg:text-lg">{f.name}</span>
            </Link>
          )
        })}
      </div>
    </section>
  )
}

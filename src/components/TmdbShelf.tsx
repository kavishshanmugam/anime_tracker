import { useEffect, useMemo, useState } from 'react'
import { previewOf } from '@/components/CardPreview'
import { useNavigate } from 'react-router-dom'
import Shelf from './Shelf'
import PosterCard from './PosterCard'
import { SkeletonText } from './Skeleton'
import { useMyList } from '@/hooks/useMyList'
import { MEDIA_LABEL, TMDB_GENRES, mediaTypeOf } from '@/lib/media'
import { onServerChanged, serverFiles, subscribeLocal } from '@/lib/server'
import { tmdbPath } from '@/lib/watch'
import type { HeroSlide } from './HeroCarousel'
import type { AnimeWithEntry, TmdbFail, TmdbItem, TmdbList } from '@/types'

// One answer per list for the session, so going back to a tab is instant.
const cache = new Map<string, TmdbItem[]>()
const pending = new Map<string, Promise<TmdbList | TmdbFail>>()
const keyOf = (m: TmdbItem) => `${m.media_type}-${m.tmdb_id}`
const when = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
const GENRE = new Map([...TMDB_GENRES.movie, ...TMDB_GENRES.tv])
export const CARD_W = 'w-[170px] shrink-0 lg:w-[190px]'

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

/** A TMDB list, asked once per session per `cacheKey` (rows and heroes share it). null while loading, [] when it cannot be had. */
export function useTmdbList(cacheKey: string, list: () => Promise<TmdbList | TmdbFail>): TmdbItem[] | null {
  const [items, setItems] = useState<TmdbItem[] | null>(cache.get(cacheKey) ?? null)
  useEffect(() => {
    if (cache.has(cacheKey)) { setItems(cache.get(cacheKey)!); return }
    let alive = true
    setItems(null)
    let p = pending.get(cacheKey) // a hero and a row asking for the same list at once: one request
    if (!p) { p = list().finally(() => pending.delete(cacheKey)); pending.set(cacheKey, p) }
    p.then(r => { if (r.ok) cache.set(cacheKey, r.items); if (alive) setItems(r.ok ? r.items : []) }).catch(() => { if (alive) setItems([]) })
    return () => { alive = false }
  }, [cacheKey]) // eslint-disable-line react-hooks/exhaustive-deps
  return items
}

/** Whether a movie / show (by TMDB id) has a file on the home server; false while unknown or without a server. */
/** `.play`: Jellyfin is set up, so Play may be offered for what is on the server (Radarr alone: the mark only, no Play). */
export function useOnServer(): ((type: string | null | undefined, tmdbId: number | null | undefined) => boolean) & { play: boolean } {
  const [files, setFiles] = useState<Awaited<ReturnType<typeof serverFiles>> | null>(null)
  // Asked again when the servers change in Settings (serverConfigChanged tells subscribeLocal's listeners) and when the
  // main process says the server changed (a download finished, Jellyfin imported): onServerChanged drops the remembered answer first.
  useEffect(() => {
    // Only the latest ask's answer is used (an older one finishing late must not overwrite it); none after unmount.
    let latest = 0, live = true
    const ask = () => { const n = ++latest; serverFiles().then(f => { if (live && n === latest) setFiles(f) }) }
    ask()
    const off = subscribeLocal(ask), off2 = onServerChanged(ask)
    return () => { live = false; off(); off2() }
  }, [])
  const has = (type: string | null | undefined, id: number | null | undefined) => !!id && (type === 'movie' ? !!files?.movie.has(id) : type === 'tv' ? !!files?.tv.has(id) : false)
  return Object.assign(has, { play: !!files?.play })
}

/** "Movie · 2024 · ★ 81% · Action · Drama" */
const metaOf = (m: TmdbItem) => [MEDIA_LABEL[mediaTypeOf(m)], m.season_year ? String(m.season_year) : '', m.mean_score ? `★ ${m.mean_score}%` : '',
  ...(m.genre_ids ?? []).map(g => GENRE.get(g) ?? '').filter(Boolean).slice(0, 2)]

/** Play straight from the server: a movie from the start, a show at the next episode of your list (its title page if it cannot be saved). */
async function playTmdb(navigate: (to: string) => void, m: TmdbItem, row: AnimeWithEntry | undefined) {
  try { const id = row?.id ?? await saveTmdb(m); navigate(`/play/${id}/${m.media_type === 'movie' ? 1 : (row?.entry?.progress ?? 0) + 1}`) } catch { openTmdb(navigate, m) }
}

/** Hero slides from a TMDB list (titles with a backdrop): Play when the file is on the server, + My List, More info. */
export function useTmdbSlides(items: TmdbItem[] | null, tag: string, skip?: (m: TmdbItem) => boolean, max = 6): HeroSlide[] {
  const navigate = useNavigate()
  const myList = useMyList()
  const onServer = useOnServer()
  return myList.hideSeen((items ?? []).filter(m => m.banner_url && !skip?.(m)), tmdbMatch).slice(0, max).map(m => {
    const row = myList.rowOf(tmdbMatch(m)), here = onServer(m.media_type, m.tmdb_id)
    return {
      key: `t${m.media_type}${m.tmdb_id}`, title: m.title, banner: m.banner_url, cover: m.cover_url, synopsis: m.synopsis, meta: metaOf(m),
      ...(here && onServer.play ? { primaryLabel: 'Play', onPrimary: () => { playTmdb(navigate, m, row) } } : {}),
      onDetails: () => openTmdb(navigate, m), ...myList.cardProps(tmdbMatch(m), () => saveTmdb(m)),
      tag: <span className="rounded-full bg-white/15 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white ring-1 ring-white/20 backdrop-blur-md">{here ? 'On your server' : tag}</span>,
    }
  })
}

/** One TMDB title as a poster: + My List, the server mark, and Play when the file is on the server. */
export function TmdbCard({ m, onServer, upcoming, width = CARD_W }: { m: TmdbItem; onServer: boolean; upcoming?: boolean; width?: string }) {
  const navigate = useNavigate()
  const myList = useMyList()
  const row = myList.rowOf(tmdbMatch(m))
  const canPlay = useOnServer().play // same remembered answer for every card
  const year = m.season_year ? ` · ${m.season_year}` : '' // kept beside Seen / In My List (a collection's order is by year)
  return (
    <div className={width}>
      <PosterCard
        title={m.title} cover={m.cover_url} backdrop={m.banner_url} synopsis={m.synopsis} onServer={onServer} meta={metaOf(m)} preview={previewOf(m)}
        subtitle={upcoming && m.release_date ? `Out ${when(m.release_date)}` : myList.seen(tmdbMatch(m)) ? <><span className="text-status-completed">Seen</span>{year}</> : myList.listed(tmdbMatch(m)) ? <><span className="text-accent">In My List</span>{year}</> : row ? <><span className="text-accent">In your lists</span>{year}</> : m.season_year ?? undefined}
        onClick={() => openTmdb(navigate, m)} onPlay={onServer && canPlay ? () => { playTmdb(navigate, m, row) } : undefined}
        {...myList.cardProps(tmdbMatch(m), () => saveTmdb(m))}
      />
      {upcoming && m.media_type === 'movie' && <UpcomingButton m={m} />}
    </div>
  )
}

/** Placeholder posters while a row loads. */
export function SkeletonRow({ n = 7, width = CARD_W }: { n?: number; width?: string }) {
  return <>{Array.from({ length: n }, (_, i) => (
    <div key={i} className={`${width} space-y-2`} aria-hidden="true">
      <div className="skeleton-shimmer aspect-[2/3] rounded-[10px] bg-bg-2" />
      <SkeletonText width="75%" height="0.8rem" />
    </div>
  ))}</>
}

/**
 * A row of movies / TV shows from one TMDB list: skeleton posters while it loads, nothing when the list is empty or
 * cannot be had (no key: the page says so once). Each card has the My List toggle (adding asks the home server for
 * it) and the server mark. `upcoming`: each movie shows its release date and a "+ My List" button under it = get it
 * when it's out (Radarr downloads it on release). `top10`: the first ten, each with its big rank number beside it.
 */
export default function TmdbShelf({ title, subtitle, list, cacheKey, viewAll, upcoming, skip, top10 }: {
  title: string; subtitle?: string; list: () => Promise<TmdbList | TmdbFail>; cacheKey: string; viewAll?: string; upcoming?: boolean
  /** Leave these out too (seen titles always are). */
  skip?: (m: TmdbItem) => boolean
  top10?: boolean
}) {
  const items = useTmdbList(cacheKey, list)
  const onServer = useOnServer()
  const { hideSeen } = useMyList()
  // Seen titles leave the row; a Top 10 then shows the next ones of the same list.
  const shown = useMemo(() => hideSeen((items ?? []).filter(m => !skip?.(m)), tmdbMatch).slice(0, top10 ? 10 : undefined), [items, top10, hideSeen]) // eslint-disable-line react-hooks/exhaustive-deps
  if (items === null) return <Shelf title={title} subtitle={subtitle}><SkeletonRow /></Shelf>
  if (!shown.length) return null
  return (
    <Shelf title={title} subtitle={subtitle} viewAll={viewAll}>
      {shown.map((m, i) => top10 ? (
        // The rank sits behind the poster's left edge, outlined, as on the big streaming services' charts. Its column is
        // the poster's height (2:3 of the card width, in rem so TV mode's bigger type scales both), so the digit ends at
        // the poster's foot and never runs into the caption under it.
        <div key={keyOf(m)} className="flex shrink-0 items-start">
          <span aria-hidden="true" className="-mr-5 flex h-[13.125rem] select-none items-end font-display text-[8.5rem] font-black leading-[0.8] tracking-tighter text-bg-0 [-webkit-text-stroke:3px_rgb(var(--text-3))] [paint-order:stroke] lg:h-[14.5rem]">{i + 1}</span>
          <TmdbCard m={m} onServer={onServer(m.media_type, m.tmdb_id)} width="relative w-[8.75rem] shrink-0 lg:w-[9.667rem]" />
        </div>
      ) : <TmdbCard key={keyOf(m)} m={m} onServer={onServer(m.media_type, m.tmdb_id)} upcoming={upcoming} />)}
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

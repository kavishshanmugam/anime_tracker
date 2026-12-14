import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibrary } from '@/hooks/useLibrary'
import HeroCarousel, { type HeroSlide } from '@/components/HeroCarousel'
import Shelf from '@/components/Shelf'
import PosterCard from '@/components/PosterCard'
import TmdbShelf, { openTmdb } from '@/components/TmdbShelf'
import ReadyShelf from '@/components/ReadyShelf'
import { getRecommendations } from '@/lib/anilist'
import { getPersonalRecommendations, pickSources, type Recommendation } from '@/lib/recommend'
import { tmdbRecommendations } from '@/lib/picks'
import { computeUpNext, type ScheduleRow } from '@/lib/upnext'
import { getResume, loadResume } from '@/lib/resume'
import { MEDIA_LABEL, mediaTypeOf, tmdbHasKey } from '@/lib/media'
import { anilistPath, watchPath } from '@/lib/watch'
import { displayTitle } from '@/lib/title'
import type { AnimeWithEntry, TmdbItem } from '@/types'

const W = 'w-[170px] lg:w-[190px]'
let trendingCache: TmdbItem[] | null = null

/**
 * Home: everything together, Netflix-style. Continue watching (anime, movies and TV: Up Next plus where you stopped in
 * the home-server player), new episodes of your shows, what arrived on your server, recommendations of every kind,
 * new and upcoming movies. The anime-only rows live on the Anime tab.
 */
export default function Home() {
  const navigate = useNavigate()
  const { entries, loading, refresh } = useLibrary()
  const [schedule, setSchedule] = useState<ScheduleRow[]>([])
  const [now, setNow] = useState(Date.now())
  const [, setResumeReady] = useState(0)
  const [animeRecs, setAnimeRecs] = useState<Recommendation[]>([])
  const [tmdbRecs, setTmdbRecs] = useState<TmdbItem[]>([])
  const [trending, setTrending] = useState<TmdbItem[]>(trendingCache ?? [])

  useEffect(() => { loadResume().then(() => setResumeReady(v => v + 1)).catch(() => {}) }, [])
  // Airing schedule → which episodes are out (as the Anime home does), re-read after each sync and every minute.
  useEffect(() => {
    const load = () => {
      const from = new Date(Date.now() - 400 * 86_400_000).toISOString(), to = new Date(Date.now() + 120 * 86_400_000).toISOString()
      window.api?.db.getAiringSchedule(from, to).then(rows => setSchedule(rows as ScheduleRow[])).catch(() => {})
    }
    load()
    refresh().catch(() => {})
    const onSync = () => { load(); refresh().catch(() => {}) }
    window.addEventListener('senpai:synced', onSync)
    const tick = setInterval(() => setNow(Date.now()), 60_000)
    return () => { window.removeEventListener('senpai:synced', onSync); clearInterval(tick) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (trendingCache) return
    tmdbHasKey().then(k => k ? window.api.tmdb.browse('trending', '') : null).then(r => { if (r?.ok) { trendingCache = r.items; setTrending(r.items) } }).catch(() => {})
  }, [])
  useEffect(() => {
    if (loading) return
    let alive = true
    if (pickSources(entries).liked.length) getPersonalRecommendations(entries, getRecommendations).then(r => { if (alive) setAnimeRecs(r.slice(0, 12)) }).catch(() => {})
    tmdbRecommendations(entries).then(r => { if (alive) setTmdbRecs(r) }).catch(() => {})
    return () => { alive = false }
  }, [loading]) // eslint-disable-line react-hooks/exhaustive-deps

  const upNext = useMemo(() => computeUpNext(entries, schedule, now), [entries, schedule, now])
  const resumeOf = (e: AnimeWithEntry, ep: number) => { const r = getResume(e.id, ep); return r ? r.t / r.d : undefined }
  const continuing = upNext.ready.filter(i => !i.isNew || getResume(i.anime.id, i.nextEp))
  const fresh = upNext.ready.filter(i => i.isNew && !getResume(i.anime.id, i.nextEp))
  const mine = useMemo(() => new Set(entries.filter(e => e.tmdb_id).map(e => `${e.media_type}-${e.tmdb_id}`)), [entries])

  // Recommendations of every kind, alternating anime and movie / TV.
  const recCards = useMemo(() => {
    const a = animeRecs.map(r => (
      <PosterCard key={`a${r.anilistId}`} width={W} title={r.title} cover={r.cover} synopsis={r.synopsis}
        meta={['Anime', r.episodes ? `${r.episodes} eps` : '', r.meanScore ? `★ ${r.meanScore}%` : '']}
        subtitle={<span className="line-clamp-1">Because you liked {r.because[0]}</span>} onClick={() => navigate(anilistPath(r.anilistId))} />
    ))
    const t = tmdbRecs.map(m => (
      <PosterCard key={`t${m.media_type}${m.tmdb_id}`} width={W} title={m.title} cover={m.cover_url} synopsis={m.synopsis}
        meta={[MEDIA_LABEL[mediaTypeOf(m)], m.season_year ? String(m.season_year) : '', m.mean_score ? `★ ${m.mean_score}%` : '']}
        subtitle={MEDIA_LABEL[mediaTypeOf(m)]} onClick={() => openTmdb(navigate, m)} />
    ))
    return Array.from({ length: Math.max(a.length, t.length) }, (_, i) => [a[i], t[i]]).flat().filter(Boolean)
  }, [animeRecs, tmdbRecs]) // eslint-disable-line react-hooks/exhaustive-deps

  // Hero: what you are watching first, then what is trending in movies and TV.
  const slides: HeroSlide[] = useMemo(() => {
    const out: HeroSlide[] = []
    for (const { anime: e, nextEp } of upNext.ready.filter(x => x.anime.banner_url).slice(0, 3)) {
      const movie = mediaTypeOf(e) === 'movie'
      out.push({
        key: `l${e.id}`, title: displayTitle(e), banner: e.banner_url, cover: e.cover_url, synopsis: e.synopsis,
        meta: [MEDIA_LABEL[mediaTypeOf(e)], e.season_year ? String(e.season_year) : ''],
        primaryLabel: movie ? 'Continue' : `Continue · E${nextEp}`, onPrimary: () => navigate(watchPath(e, nextEp)), onDetails: () => navigate(`/anime/${e.id}`),
        tag: <span className="rounded bg-accent/20 px-2 py-1 text-xs font-bold uppercase tracking-wide text-accent">Continue watching</span>,
      })
    }
    for (const m of trending.filter(x => x.banner_url && !mine.has(`${x.media_type}-${x.tmdb_id}`))) {
      if (out.length >= 6) break
      out.push({
        key: `t${m.media_type}${m.tmdb_id}`, title: m.title, banner: m.banner_url, cover: m.cover_url, synopsis: m.synopsis,
        meta: [MEDIA_LABEL[mediaTypeOf(m)], m.season_year ? String(m.season_year) : '', m.mean_score ? `★ ${m.mean_score}%` : ''],
        primaryLabel: 'More info', onPrimary: () => openTmdb(navigate, m), onDetails: () => openTmdb(navigate, m),
        tag: <span className="rounded bg-white/10 px-2 py-1 text-xs font-bold uppercase tracking-wide text-text-1">Trending</span>,
      })
    }
    return out
  }, [upNext, trending, mine]) // eslint-disable-line react-hooks/exhaustive-deps

  const card = ({ anime: e, nextEp, isNew }: (typeof upNext.ready)[number]) => (
    <PosterCard key={e.id} width={W} title={displayTitle(e)} cover={e.cover_url} synopsis={e.synopsis} accent={e.cover_accent}
      meta={[MEDIA_LABEL[mediaTypeOf(e)], mediaTypeOf(e) === 'movie' ? '' : `E${nextEp}`]}
      progress={resumeOf(e, nextEp) ?? (e.episodes_total ? (e.entry?.progress ?? 0) / e.episodes_total : undefined)}
      badge={isNew ? <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">New</span> : undefined}
      subtitle={`${MEDIA_LABEL[mediaTypeOf(e)]}${mediaTypeOf(e) === 'movie' ? '' : ` · ${getResume(e.id, nextEp) ? 'Resume' : 'Next'} E${nextEp}`}`}
      onClick={() => navigate(`/anime/${e.id}`)} onPlay={() => navigate(watchPath(e, nextEp))} />
  )

  return (
    <div className="pb-16">
      <HeroCarousel slides={slides} />
      <div className="relative z-10 -mt-16 space-y-10 [[data-theme=light]_&]:mt-8">
        {!loading && entries.length === 0 && (
          <div className="mx-4 rounded-card border border-accent/30 bg-accent/10 p-5 lg:mx-10">
            <p className="font-display text-lg font-bold text-text-1">Welcome to Home Media</p>
            <p className="text-sm text-text-2">Find movies and shows on the Movies and TV tabs, anime on the Anime tab — what you add shows up here.</p>
          </div>
        )}
        {continuing.length > 0 && <Shelf title="Continue watching" subtitle="Movies, shows and anime you are in the middle of">{continuing.map(card)}</Shelf>}
        {fresh.length > 0 && <Shelf title="New episodes" subtitle="Out since you last watched">{fresh.map(card)}</Shelf>}
        <ReadyShelf />
        {recCards.length > 0 && <Shelf title="Recommended for you" subtitle="Movies, shows and anime like the ones you liked">{recCards}</Shelf>}
        <TmdbShelf title="New movies" subtitle="In cinemas now" cacheKey="movie-new" list={() => window.api.tmdb.browse('new', 'movie')} viewAll="/movies" />
        <TmdbShelf title="Coming soon" subtitle="Ask for it now: it downloads by itself on release" cacheKey="movie-upcoming" list={() => window.api.tmdb.browse('upcoming', 'movie')} upcoming viewAll="/movies" />
        <TmdbShelf title="Trending TV" cacheKey="tv-trending" list={() => window.api.tmdb.browse('trending', 'tv')} viewAll="/tv" />
      </div>
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { previewOf } from '@/components/CardPreview'
import { useNavigate } from 'react-router-dom'
import { useLibrary } from '@/hooks/useLibrary'
import HeroCarousel, { type HeroSlide } from '@/components/HeroCarousel'
import Shelf from '@/components/Shelf'
import PosterCard from '@/components/PosterCard'
import TmdbShelf, { TmdbCard, tmdbMatch, useOnServer, useTmdbList, useTmdbSlides } from '@/components/TmdbShelf'
import { useMyList } from '@/hooks/useMyList'
import FranchiseTiles from '@/components/FranchiseTiles'
import { finishedTitles } from '@/lib/collections'
import ReadyShelf from '@/components/ReadyShelf'
import { getAnimeById, getRecommendations } from '@/lib/anilist'
import { getPersonalRecommendations, pickSources, type Recommendation } from '@/lib/recommend'
import { tmdbRecommendations } from '@/lib/picks'
import { computeUpNext, type ScheduleRow } from '@/lib/upnext'
import { getResume, loadResume } from '@/lib/resume'
import { MEDIA_LABEL, mediaTypeOf, tmdbHasKey } from '@/lib/media'
import { serverConfig } from '@/lib/server'
import TmdbSetup from '@/components/TmdbSetup'
import { Link } from 'react-router-dom'
import { anilistPath, ensureLocal, watchPath } from '@/lib/watch'
import { displayTitle } from '@/lib/title'
import type { AnimeWithEntry, TmdbItem } from '@/types'

const W = 'w-[170px] lg:w-[190px]'
const NO_KEY = { ok: false as const, reason: 'no-key' as const, message: 'No TMDB key' }
/** Trending this week, movies and TV together (the hero's second half); nothing without a TMDB key. */
const trendingAll = async () => (await tmdbHasKey()) ? window.api.tmdb.browse('trending', '') : NO_KEY
// Category rows (TMDB genre ids): a few broad ones, as the big services' home pages have.
const CATEGORIES: [string, number][] = [['Action & adventure', 28], ['Comedy', 35], ['Animation for everyone', 16]]
let starred: { name: string; items: TmdbItem[]; ids: string } | null = null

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
  const trending = useTmdbList('all-trending', trendingAll)
  const [hasKey, setHasKey] = useState<boolean | null>(null) // null: not known yet (the hero keeps its place meanwhile)
  const [star, setStar] = useState(starred)
  const onServer = useOnServer()
  const myList = useMyList()
  const [hasServer, setHasServer] = useState<boolean | null>(null)
  useEffect(() => { tmdbHasKey().then(setHasKey); serverConfig().then(c => setHasServer(!!(c?.sonarr || c?.radarr || c?.jellyfin))) }, [])

  useEffect(() => { loadResume().then(() => setResumeReady(v => v + 1)).catch(() => {}) }, [])
  // Airing schedule → which episodes are out (as the Anime home does), re-read after each sync and every minute.
  useEffect(() => {
    const load = () => {
      const from = new Date(Date.now() - 400 * 86_400_000).toISOString(), to = new Date(Date.now() + 120 * 86_400_000).toISOString()
      window.api?.db.getAiringSchedule(from, to, true).then(rows => setSchedule(rows as ScheduleRow[])).catch(() => {})
    }
    load()
    refresh().catch(() => {})
    const onSync = () => { load(); refresh().catch(() => {}) }
    window.addEventListener('senpai:synced', onSync)
    const tick = setInterval(() => setNow(Date.now()), 60_000)
    return () => { window.removeEventListener('senpai:synced', onSync); clearInterval(tick) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // "Starring …": the actor in most of the movies / shows you finished, asked again whenever that list changes;
  // fewer than two finished titles: no row (and nothing remembered).
  const finished = useMemo(() => finishedTitles(entries), [entries])
  const finishedIds = finished.map(t => `${t.type}${t.id}`).join()
  useEffect(() => {
    if (loading) return
    if (finished.length < 2) { starred = null; setStar(null); return }
    if (starred?.ids === finishedIds) { setStar(starred); return }
    let alive = true
    tmdbHasKey().then(k => k ? window.api.tmdb.starring(finished) : null).then(r => {
      if (!r?.ok || !alive) return
      starred = { name: r.person?.name ?? '', items: r.items, ids: finishedIds }
      setStar(starred)
    }).catch(() => {})
    return () => { alive = false }
  }, [loading, finishedIds]) // eslint-disable-line react-hooks/exhaustive-deps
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
  // Seen titles leave every row here (the one shared filter; TmdbShelf and the hero apply it themselves).
  const a = myList.hideSeen(animeRecs, r => ({ anilistId: r.anilistId, malId: r.malId })).map(r => (
    <PosterCard key={`a${r.anilistId}`} width={W} title={r.title} cover={r.cover} synopsis={r.synopsis}
      meta={['Anime', r.episodes ? `${r.episodes} eps` : '', r.meanScore ? `★ ${r.meanScore}%` : '']}
      subtitle={<span className="line-clamp-1">Because you liked {r.because[0]}</span>} onClick={() => navigate(anilistPath(r.anilistId))}
      {...myList.cardProps({ anilistId: r.anilistId, malId: r.malId }, async () => ensureLocal(await getAnimeById(r.anilistId)))} />
  ))
  const t = myList.hideSeen(tmdbRecs, tmdbMatch).map(m => <TmdbCard key={`t${m.media_type}${m.tmdb_id}`} m={m} onServer={onServer(m.media_type, m.tmdb_id)} />)
  const recCards = Array.from({ length: Math.max(a.length, t.length) }, (_, i) => [a[i], t[i]]).flat().filter(Boolean)

  // Hero: what you are watching first, then what is trending in movies and TV.
  const trendSlides = useTmdbSlides(trending, 'Trending', m => mine.has(`${m.media_type}-${m.tmdb_id}`))
  const slides: HeroSlide[] = (() => {
    const out: HeroSlide[] = []
    for (const { anime: e, nextEp } of upNext.ready.filter(x => x.anime.banner_url).slice(0, 3)) {
      const movie = mediaTypeOf(e) === 'movie'
      out.push({
        key: `l${e.id}`, title: displayTitle(e), banner: e.banner_url, cover: e.cover_url, synopsis: e.synopsis,
        meta: [MEDIA_LABEL[mediaTypeOf(e)], e.season_year ? String(e.season_year) : ''],
        primaryLabel: movie ? 'Continue' : `Continue · E${nextEp}`, onPrimary: () => navigate(watchPath(e, nextEp)), onDetails: () => navigate(`/anime/${e.id}`),
        tag: <span className="rounded-full bg-accent/25 px-3 py-1 text-xs font-bold uppercase tracking-wider text-white ring-1 ring-accent/50 backdrop-blur-md">Continue watching</span>,
      })
    }
    return [...out, ...trendSlides].slice(0, 6)
  })()

  const card = ({ anime: e, nextEp, isNew }: (typeof upNext.ready)[number]) => (
    <PosterCard key={e.id} width={W} title={displayTitle(e)} cover={e.cover_url} backdrop={e.banner_url} synopsis={e.synopsis} accent={e.cover_accent}
      onServer={onServer(e.media_type, e.tmdb_id)} preview={previewOf(e)}
      meta={[MEDIA_LABEL[mediaTypeOf(e)], mediaTypeOf(e) === 'movie' ? '' : `E${nextEp}`]}
      progress={resumeOf(e, nextEp) ?? (e.episodes_total ? (e.entry?.progress ?? 0) / e.episodes_total : undefined)}
      badge={isNew ? <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">New</span> : undefined}
      subtitle={`${MEDIA_LABEL[mediaTypeOf(e)]}${mediaTypeOf(e) === 'movie' ? '' : ` · ${getResume(e.id, nextEp) ? 'Resume' : 'Next'} E${nextEp}`}`}
      onClick={() => navigate(`/anime/${e.id}`)} onPlay={() => navigate(watchPath(e, nextEp))} {...myList.cardProps({ id: e.id })} />
  )

  return (
    <div className="pb-16">
      <h1 className="sr-only">Home</h1>
      {hasKey !== false || slides.length ? <HeroCarousel slides={slides} /> : <div className="h-[60px]" />}
      <div className={`relative z-10 space-y-10 ${hasKey !== false || slides.length ? '-mt-16 [.tv_&]:mt-0 [[data-theme=light]_&]:mt-8' : 'mt-6'}`}>
        {/* What you are in the middle of and what just arrived come first, right under the hero. */}
        {continuing.length > 0 && <Shelf title="Continue watching" subtitle="Movies, shows and anime you are in the middle of">{continuing.map(card)}</Shelf>}
        <ReadyShelf />
        {fresh.length > 0 && <Shelf title="New episodes" subtitle="Out since you last watched">{fresh.map(card)}</Shelf>}
        {!loading && entries.length === 0 && hasKey !== false && (
          <div className="mx-4 rounded-card border border-accent/30 bg-accent/10 p-5 lg:mx-10">
            <p className="font-display text-lg font-bold text-text-1">Welcome to Home Media</p>
            <p className="text-sm text-text-2">Find movies and shows on the Movies and TV tabs, anime on the Anime tab — what you add shows up here.</p>
          </div>
        )}
        {hasKey === false && (
          <div className="mx-4 rounded-card border border-accent/30 bg-accent/10 p-5 lg:mx-10 space-y-2">
            <p className="font-display text-lg font-bold text-text-1">Add movies and TV shows</p>
            <TmdbSetup className="!text-text-2" />
            <Link to="/settings?tab=accounts" className="inline-block rounded-[4px] bg-accent px-5 py-2 text-sm font-semibold text-white hover:bg-accent-hover">Open Settings → Accounts</Link>
          </div>
        )}
        {hasServer === false && (
          <div className="mx-4 rounded-card border border-accent/30 bg-accent/10 p-5 lg:mx-10 space-y-2">
            <p className="font-display text-lg font-bold text-text-1">Connect your home server</p>
            <p className="text-sm text-text-2">Optional: with Sonarr, Radarr and Jellyfin, + My List downloads the title and Play uses your own files.</p>
            <Link to="/settings?tab=server" className="inline-block rounded-[4px] border border-accent/60 px-5 py-2 text-sm font-semibold text-accent hover:bg-accent/10">Open Settings → Home server</Link>
          </div>
        )}
        {recCards.length > 0 && <Shelf title="Recommended for you" subtitle="Movies, shows and anime like the ones you liked">{recCards}</Shelf>}
        {hasKey && <FranchiseTiles />}
        {hasKey && (<>
          <TmdbShelf title="Top 10 movies this week" cacheKey="movie-trending" list={() => window.api.tmdb.browse('trending', 'movie')} top10 viewAll="/movies" />
          <TmdbShelf title="New movies" subtitle="In cinemas now" cacheKey="movie-new" list={() => window.api.tmdb.browse('new', 'movie')} viewAll="/movies" />
          <TmdbShelf title="Top 10 shows this week" cacheKey="tv-trending" list={() => window.api.tmdb.browse('trending', 'tv')} top10 viewAll="/tv" />
          {star && myList.hideSeen(star.items, tmdbMatch).length > 0 && (
            <Shelf title={`Starring ${star.name}`} subtitle="In more of the movies and shows you finished than anyone else">
              {myList.hideSeen(star.items, tmdbMatch).map(m => <TmdbCard key={`s${m.tmdb_id}`} m={m} onServer={onServer(m.media_type, m.tmdb_id)} />)}
            </Shelf>
          )}
          <TmdbShelf title="Coming soon" subtitle="Ask for it now: it downloads by itself on release" cacheKey="movie-upcoming" list={() => window.api.tmdb.browse('upcoming', 'movie')} upcoming viewAll="/movies" />
          {CATEGORIES.map(([name, g]) => <TmdbShelf key={g} title={name} cacheKey={`movie-genre-${g}`} list={() => window.api.tmdb.browse('genre', 'movie', 1, g)} viewAll="/movies" />)}
        </>)}
      </div>
    </div>
  )
}

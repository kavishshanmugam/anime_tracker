import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { useMyList } from '@/hooks/useMyList'
import { inMyList, stopQuietly } from '@/lib/mylist'
import HeroCarousel, { type HeroSlide } from '@/components/HeroCarousel'
import Shelf from '@/components/Shelf'
import PosterCard from '@/components/PosterCard'
import { animePreview, previewOf } from '@/components/CardPreview'
import EpisodeCard from '@/components/EpisodeCard'
import { getAnimeById, getRecommendations, getSeasonAnime, getTrendingAnime } from '@/lib/anilist'
import { getBecauseShelves, getPersonalRecommendations, pickRandom, pickSources, type BecauseShelf, type Recommendation } from '@/lib/recommend'
import { getEpisodeMeta, type EpisodeMeta } from '@/lib/episodes'
import { anilistPath, ensureLocal, watchPath } from '@/lib/watch'
import { completionTotal, isAnime } from '@/lib/media'
import { computeUpNext, nextAiringByAnime, timeUntil, type ScheduleRow } from '@/lib/upnext'
import { useDubs } from '@/hooks/useDubs'
import { progressAfterWatching } from '@/lib/progress'
import { dayKey } from '@/lib/stats'
import { getResume, loadResume } from '@/lib/resume'
import type { AniListMedia, AnimeWithEntry } from '@/types'
import { displayTitle } from '@/lib/title'
import { announceCompleted } from '@/components/FinishedModal'
import AnimeTabs from '@/components/AnimeTabs'

function currentSeason() {
  const m = new Date().getMonth()
  return { season: m < 3 ? 'WINTER' : m < 6 ? 'SPRING' : m < 9 ? 'SUMMER' : 'FALL', year: new Date().getFullYear() }
}
const titleCase = (s: string | null | undefined) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '')
const isStale = (d: string | null) => !!d && Date.now() - new Date(d).getTime() > 90 * 86_400_000

// Remote shelves are cached for the session so going back to Home is instant.
let remoteCache: { trending: AniListMedia[]; season: AniListMedia[] } | null = null

/** The Anime tab's home (the app's home before 0.8): up next, recommendations, what is airing. */
export default function AnimeHome() {
  const navigate = useNavigate()
  const { entries: everything, loading, updateEntry, refresh } = useLibrary()
  // Anime only: movies and TV shows have their own tabs, and Home mixes everything.
  const entries = useMemo(() => everything.filter(isAnime), [everything])
  const { toast } = useToast()
  const [trending, setTrending] = useState<AniListMedia[]>(remoteCache?.trending ?? [])
  const [season, setSeason] = useState<AniListMedia[]>(remoteCache?.season ?? [])
  const [epMeta, setEpMeta] = useState<Record<number, Map<number, EpisodeMeta>>>({})
  const [schedule, setSchedule] = useState<ScheduleRow[]>([])
  const [cardMenu, setCardMenu] = useState<number | null>(null)
  const [, setResumeReady] = useState(0)
  useEffect(() => { loadResume().then(() => setResumeReady(v => v + 1)).catch(() => {}) }, [])
  const [now, setNow] = useState(Date.now())
  const dubOf = useDubs()
  const [recs, setRecs] = useState<Recommendation[]>([])
  const [because, setBecause] = useState<BecauseShelf[]>([])
  const [surpriseId, setSurpriseId] = useState<number | null>(null)
  const [surpriseMax, setSurpriseMax] = useState(0)
  const [surpriseEmpty, setSurpriseEmpty] = useState(false)

  // Personal picks (cached for a day, so this is instant after the first run).
  useEffect(() => {
    if (loading || !pickSources(entries).liked.length) return
    let cancelled = false
    getPersonalRecommendations(entries, getRecommendations)
      .then(r => { const shown = r.slice(0, 24); if (!cancelled) setRecs(shown); return shown.map(x => x.anilistId) }, () => [] as number[])
      // Afterwards, so the per-show recommendations it just cached are reused; skip what the shelf above already shows.
      .then(shown => cancelled ? [] : getBecauseShelves(entries, getRecommendations, shown))
      .then(s => { if (!cancelled) setBecause(s) }).catch(() => {})
    return () => { cancelled = true }
  }, [loading, entries])

  // Airing schedule → which episodes are actually out. Reload on mount, after each sync,
  // and tick the clock every minute so a newly aired episode appears without a restart.
  useEffect(() => {
    const load = () => {
      const from = new Date(Date.now() - 400 * 86_400_000).toISOString()
      const to = new Date(Date.now() + 120 * 86_400_000).toISOString()
      window.api?.db.getAiringSchedule(from, to, true).then(rows => setSchedule(rows as ScheduleRow[])).catch(() => {})
    }
    load()
    refresh().catch(() => {}) // pick up progress made in the player
    const onSync = () => { load(); refresh().catch(() => {}) }
    window.addEventListener('senpai:synced', onSync)
    const tick = setInterval(() => setNow(Date.now()), 60_000)
    return () => { window.removeEventListener('senpai:synced', onSync); clearInterval(tick) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (remoteCache) return
    const { season: s, year } = currentSeason()
    Promise.all([getTrendingAnime(20).catch(() => []), getSeasonAnime(s, year).catch(() => [])]).then(([t, se]) => {
      remoteCache = { trending: t, season: se }
      setTrending(t)
      setSeason(se)
    })
  }, [])

  const upNext = useMemo(() => computeUpNext(entries, schedule, now), [entries, schedule, now])
  const nextAiring = useMemo(() => nextAiringByAnime(schedule, now), [schedule, now])
  const continueWatching = useMemo(() => upNext.ready.map(i => i.anime), [upNext])
  const watchlist = useMemo(() => entries.filter(e => e.entry?.my_status === 'plan_to_watch'), [entries])
  const recentlyFinished = useMemo(() => entries
    .filter(e => e.entry?.my_status === 'completed')
    .sort((a, b) => (b.entry?.finished_at ?? b.entry?.last_watched_at ?? '').localeCompare(a.entry?.finished_at ?? a.entry?.last_watched_at ?? ''))
    .slice(0, 20), [entries])
  // "Surprise me": the pick is looked up in `entries` so it disappears once it leaves the watchlist.
  const surprise = watchlist.find(e => e.id === surpriseId)
  const rollSurprise = (max = surpriseMax) => {
    const opts = { maxEpisodes: max || undefined }
    const pick = pickRandom(entries, { ...opts, excludeId: surprise?.id }) ?? pickRandom(entries, opts) // only one candidate → keep showing it
    setSurpriseId(pick?.id ?? null)
    setSurpriseEmpty(!pick)
  }
  const libraryByAnilist = useMemo(() => {
    const byAl = new Map(entries.filter(e => e.anilist_id).map(e => [e.anilist_id!, e]))
    const byMal = new Map(entries.filter(e => e.mal_id).map(e => [e.mal_id!, e]))
    // MAL imports have no AniList id until their details are fetched — fall back to the MAL id.
    const of = (m: { id: number; idMal?: number | null }) => byAl.get(m.id) ?? (m.idMal ? byMal.get(m.idMal) : undefined)
    return { get: of, has: (m: { id: number; idMal?: number | null }) => !!of(m) }
  }, [entries])

  // Episode thumbnails for Continue Watching.
  useEffect(() => {
    for (const e of continueWatching.slice(0, 12)) {
      if (!e.anilist_id || epMeta[e.anilist_id]) continue
      getEpisodeMeta(e.anilist_id).then(m => setEpMeta(prev => ({ ...prev, [e.anilist_id!]: m }))).catch(() => {})
    }
  }, [continueWatching]) // eslint-disable-line react-hooks/exhaustive-deps

  const myList = useMyList()
  const listMatch = (m: AniListMedia) => ({ id: libraryByAnilist.get(m)?.id, anilistId: m.id, malId: m.idMal })
  const recMatch = (r: Recommendation) => ({ anilistId: r.anilistId, malId: r.malId })
  /** Discovery shelves skip what you've seen (the shared filter) or dropped. */
  const unseen = (m: AniListMedia) => !myList.seen(listMatch(m)) && libraryByAnilist.get(m)?.entry?.my_status !== 'dropped'

  const playMedia = async (media: AniListMedia) => {
    const local = libraryByAnilist.get(media)
    if (local) { navigate(watchPath(local, (local.entry?.progress ?? 0) + 1)); return }
    try {
      const id = await ensureLocal(media)
      const anime = await window.api.db.getAnime(id)
      if (anime) navigate(watchPath(anime, 1))
    } catch { navigate(anilistPath(media.id)) }
  }

  /** Up Next card actions: change the whole show's status. */
  const setShowStatus = async (item: AnimeWithEntry, status: 'completed' | 'on_hold' | 'dropped' | 'remove') => {
    setCardMenu(null)
    try {
      if (status === 'remove') {
        await window.api.db.deleteLibraryEntry(item.id)
        await refresh()
        // Quick action: downloads My List started stop, what is on the server is kept (no question).
        const stopped = inMyList(item.entry) ? await stopQuietly([item.id]) : 0
        toast(`Removed ${displayTitle(item)}${stopped ? ' — no more downloads for it; what is on your server is kept' : ''}`)
        return
      }
      const today = dayKey(new Date())
      await updateEntry(item.id, status === 'completed'
        ? { my_status: 'completed', progress: item.episodes_total ?? item.entry?.progress ?? 0, finished_at: today }
        : { my_status: status })
      toast(status === 'completed' ? `${displayTitle(item)} marked completed` : status === 'dropped' ? `Dropped ${displayTitle(item)}` : `${displayTitle(item)} put on hold`)
      if (status === 'completed') announceCompleted(item.id)
    } catch { toast('Failed to update') }
  }

  const markNext = async (item: AnimeWithEntry) => {
    const next = (item.entry?.progress ?? 0) + 1
    const updates = progressAfterWatching({ entry: item.entry ?? null, episode: next, episodesTotal: completionTotal(item) }) ?? {}
    try {
      await updateEntry(item.id, updates)
      await window.api?.db.addWatchEvent({ anime_id: item.id, episode: next, source: 'manual', watched_at: new Date().toISOString() })
      toast(updates.my_status === 'completed' ? 'Completed!' : `Marked E${next} watched`)
      if (updates.my_status === 'completed') announceCompleted(item.id)
    } catch { toast('Failed to update') }
  }

  // Hero: what you're watching first, then what's trending.
  const slides: HeroSlide[] = useMemo(() => {
    const out: HeroSlide[] = []
    for (const e of continueWatching.filter(x => x.banner_url).slice(0, 3)) {
      const next = (e.entry?.progress ?? 0) + 1
      out.push({
        key: `l${e.id}`, title: displayTitle(e), banner: e.banner_url, cover: e.cover_url, synopsis: e.synopsis,
        meta: [e.format ?? '', e.season_year ? String(e.season_year) : '', e.episodes_total ? `${e.entry?.progress ?? 0}/${e.episodes_total} watched` : ''],
        primaryLabel: `Continue · E${next}`,
        onPrimary: () => navigate(watchPath(e, next)),
        onDetails: () => navigate(`/anime/${e.id}`),
        tag: <span className="rounded bg-accent/20 px-2 py-1 text-xs font-bold uppercase tracking-wide text-accent">Up next</span>,
      })
    }
    for (const m of trending.filter(x => x.bannerImage && unseen(x))) {
      if (out.length >= 6) break
      if (out.some(o => o.title === (m.title.english ?? m.title.romaji))) continue
      const local = libraryByAnilist.get(m)
      out.push({
        key: `t${m.id}`, title: m.title.english ?? m.title.romaji, banner: m.bannerImage, cover: m.coverImage.extraLarge ?? m.coverImage.large,
        synopsis: m.description,
        meta: [titleCase(m.format), m.seasonYear ? String(m.seasonYear) : '', m.genres.slice(0, 3).join(', '), m.meanScore ? `★ ${m.meanScore}%` : ''],
        primaryLabel: local ? `Continue · E${(local.entry?.progress ?? 0) + 1}` : 'Start watching E1',
        onPrimary: () => playMedia(m),
        onDetails: () => navigate(anilistPath(m.id)),
        ...myList.cardProps(listMatch(m), () => ensureLocal(m)),
        tag: <span className="rounded bg-white/10 px-2 py-1 text-xs font-bold uppercase tracking-wide text-text-1">Trending</span>,
      })
    }
    return out
  }, [continueWatching, trending, libraryByAnilist]) // eslint-disable-line react-hooks/exhaustive-deps


  const mediaPoster = (m: AniListMedia) => {
    const local = libraryByAnilist.get(m)
    return (
      <PosterCard key={m.id} width="w-[170px] lg:w-[190px]"
        title={m.title.english ?? m.title.romaji}
        cover={m.coverImage.extraLarge ?? m.coverImage.large} backdrop={m.bannerImage} preview={animePreview(m.id)}
        synopsis={m.description}
        meta={[titleCase(m.format), m.episodes ? `${m.episodes} eps` : '', m.meanScore ? `★ ${m.meanScore}%` : '']}
        subtitle={local ? <span className="text-accent">In your lists</span> : m.genres.slice(0, 2).join(' · ')}
        dub={dubOf(m.idMal, m.status)}
        onClick={() => navigate(anilistPath(m.id))}
        onPlay={() => playMedia(m)}
        {...myList.cardProps(listMatch(m), () => ensureLocal(m))}
      />
    )
  }

  const libraryPoster = (e: AnimeWithEntry) => (
    <PosterCard key={e.id} width="w-[170px] lg:w-[190px]"
      title={displayTitle(e)} cover={e.cover_url} backdrop={e.banner_url} preview={previewOf(e)} synopsis={e.synopsis} accent={e.cover_accent} dub={dubOf(e.mal_id, e.airing_status)}
      meta={[e.format ?? '', e.episodes_total ? `${e.episodes_total} eps` : '']}
      subtitle={e.entry?.my_status === 'completed' ? 'Completed' : e.format ?? undefined}
      onClick={() => navigate(`/anime/${e.id}`)}
      onPlay={() => navigate(watchPath(e, e.entry?.my_status === 'completed' ? 1 : (e.entry?.progress ?? 0) + 1))}
      {...myList.cardProps({ id: e.id })}
    />
  )

  const { season: sName, year } = currentSeason()

  return (
    <div className="pb-16">
      <h1 className="sr-only">Anime</h1>
      <HeroCarousel slides={slides} />

      {/* Pulled up over the hero's fade; in the light theme the hero stays dark, so the content starts below it instead. */}
      <div className="relative z-10 -mt-16 space-y-10 [[data-theme=light]_&]:mt-8">
        <AnimeTabs className="px-4 lg:px-10" />
        {!loading && entries.length === 0 && (
          <div className="mx-4 flex flex-wrap items-center justify-between gap-4 rounded-card border border-accent/30 bg-accent/10 p-5 lg:mx-10">
            <div>
              <p className="font-display text-lg font-bold text-text-1">Bring your list with you</p>
              <p className="text-sm text-text-2">Import from MyAnimeList or AniList and your progress shows up here.</p>
            </div>
            <button onClick={() => navigate('/settings?tab=library')} className="rounded-[4px] bg-accent px-5 py-2.5 text-sm font-bold uppercase text-white hover:bg-accent-hover">
              Import list
            </button>
          </div>
        )}

        {upNext.ready.length > 0 && (
          <Shelf title="Up Next" subtitle="Episodes ready for you to watch" viewAll="/library?status=watching">
            {upNext.ready.map(item => {
              const e = item.anime
              const next = item.nextEp
              const meta = e.anilist_id ? epMeta[e.anilist_id]?.get(next) : undefined
              const final = completionTotal(e) != null && next === e.episodes_total // not for a movie / TV row that is still running
              const upcoming = nextAiring.get(e.id) // airing show you're behind on: when the one after the aired ones lands
              const badge = item.isNew
                ? <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold uppercase text-white">New episode</span>
                : final
                  ? <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-bold text-white">Final episode</span>
                  : isStale(e.entry?.last_watched_at ?? null)
                    ? <span className="rounded bg-status-onhold/90 px-1.5 py-0.5 text-[10px] font-bold text-white">Untouched 3+ months</span>
                    : item.behind > 1 && Number.isFinite(item.behind)
                      ? <span className="rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-text-1">{item.behind} episodes left</span>
                      : undefined
              return (
                <div key={e.id} className="group/cw relative w-[280px] shrink-0 lg:w-[320px]">
                  <EpisodeCard
                    seriesTitle={displayTitle(e)} episode={next} episodeTitle={meta?.title}
                    thumbnail={meta?.thumbnail} fallback={e.banner_url ?? e.cover_url}
                    progress={(() => { const r = getResume(e.id, next); return r ? r.t / r.d : e.episodes_total ? (e.entry?.progress ?? 0) / e.episodes_total : undefined })()}
                    badge={getResume(e.id, next) ? <span className="rounded bg-black/70 px-1.5 py-0.5 text-[10px] font-bold text-text-1">Resume</span> : badge}
                    onClick={() => navigate(watchPath(e, next))}
                  />
                  {upcoming && (
                    <p className="mt-1 text-xs font-semibold text-accent" title={new Date(upcoming.airing_at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}>
                      E{upcoming.episode} airs in {timeUntil(Date.parse(upcoming.airing_at), now)}
                    </p>
                  )}
                  <div data-theme="dark" className={`absolute right-2 top-2 flex gap-1 transition-opacity ${cardMenu === e.id ? 'opacity-100' : 'opacity-0 group-hover/cw:opacity-100'}`}>
                    <button onClick={() => markNext(e)} title={`Mark E${next} watched`}
                      className="rounded bg-black/70 px-2 py-1 text-[11px] font-semibold text-text-1 hover:bg-accent">✓ E{next}</button>
                    <button onClick={() => setCardMenu(cardMenu === e.id ? null : e.id)} title="More"
                      className="rounded bg-black/70 px-2 py-1 text-[11px] font-bold text-text-1 hover:bg-bg-2">⋯</button>
                  </div>
                  {cardMenu === e.id && (
                    <div className="absolute right-2 top-10 z-30 w-48 rounded-card border border-border bg-bg-1 p-1 shadow-2xl" onMouseLeave={() => setCardMenu(null)}>
                      {e.airing_status !== 'RELEASING' && (
                        <button onClick={() => setShowStatus(e, 'completed')} className="w-full rounded px-3 py-2 text-left text-sm text-status-completed hover:bg-bg-2">✓ Mark show completed</button>
                      )}
                      <button onClick={() => setShowStatus(e, 'on_hold')} className="w-full rounded px-3 py-2 text-left text-sm text-status-onhold hover:bg-bg-2">⏸ Put on hold</button>
                      <button onClick={() => setShowStatus(e, 'dropped')} className="w-full rounded px-3 py-2 text-left text-sm text-status-dropped hover:bg-bg-2">✕ Drop</button>
                      <button onClick={() => navigate(`/anime/${e.id}`)} className="w-full rounded px-3 py-2 text-left text-sm text-text-2 hover:bg-bg-2">☰ Show details & watch order</button>
                      <button onClick={() => setShowStatus(e, 'remove')} className="w-full rounded border-t border-border px-3 py-2 text-left text-sm text-text-3 hover:bg-bg-2 hover:text-status-dropped">Remove from my lists</button>
                    </div>
                  )}
                </div>
              )
            })}
          </Shelf>
        )}

        {upNext.waiting.length > 0 && (
          <Shelf title="Caught Up" subtitle="Airing shows you're up to date on — they move back to Up Next when the next episode airs">
            {upNext.waiting.map(w => (
              <button key={w.anime.id} onClick={() => navigate(`/anime/${w.anime.id}`)}
                className="group flex w-[300px] shrink-0 items-center gap-3 rounded-card border border-border bg-bg-1 p-2 text-left hover:bg-bg-2">
                <div className="h-[84px] w-[56px] shrink-0 overflow-hidden rounded-[4px] bg-bg-2">
                  {w.anime.cover_url && <img src={w.anime.cover_url} alt="" loading="lazy" className="h-full w-full object-cover" />}
                </div>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-text-1 group-hover:text-accent">{displayTitle(w.anime)}</p>
                  <p className="mt-0.5 text-xs text-text-3">Watched {w.anime.entry?.progress ?? 0}{w.anime.episodes_total ? ` / ${w.anime.episodes_total}` : ''}</p>
                  <p className="mt-1 text-xs font-semibold text-accent">
                    {w.airsAt
                      ? <>E{w.nextEp} in {timeUntil(w.airsAt, now)} <span className="font-normal text-text-3">· {new Date(w.airsAt).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</span></>
                      : <>E{w.nextEp} · date not announced</>}
                  </p>
                </div>
              </button>
            ))}
          </Shelf>
        )}

        {recs.length > 0 && (
          <Shelf title="Recommended for You" subtitle="Based on what you've finished and liked" viewAll="/for-you">
            {myList.hideSeen(recs, recMatch).map(r => (
              <PosterCard key={r.anilistId} width="w-[170px] lg:w-[190px]"
                title={r.title} cover={r.cover} backdrop={r.banner} preview={animePreview(r.anilistId)} synopsis={r.synopsis}
                meta={[r.format ?? '', r.episodes ? `${r.episodes} eps` : '', r.meanScore ? `★ ${r.meanScore}%` : '']}
                dub={dubOf(r.malId, r.status)}
                subtitle={<span className="line-clamp-1">Because you liked {r.because[0]}</span>}
                onClick={() => navigate(anilistPath(r.anilistId))}
                {...myList.cardProps(recMatch(r), async () => ensureLocal(await getAnimeById(r.anilistId)))}
              />
            ))}
          </Shelf>
        )}

        {because.map(b => (
          <Shelf key={b.seed.id} title={`Because you watched ${displayTitle(b.seed)}`}>
            {myList.hideSeen(b.items, m => ({ anilistId: m.id, malId: m.idMal })).map(m => (
              <PosterCard key={m.id} width="w-[170px] lg:w-[190px]"
                title={m.title.english ?? m.title.romaji} cover={m.coverImage.extraLarge ?? m.coverImage.large} backdrop={m.bannerImage} preview={animePreview(m.id)} synopsis={m.description}
                meta={[titleCase(m.format), m.episodes ? `${m.episodes} eps` : '', m.meanScore ? `★ ${m.meanScore}%` : '']}
                dub={dubOf(m.idMal, m.status)}
                subtitle={m.genres.slice(0, 2).join(' · ')}
                onClick={() => navigate(anilistPath(m.id))}
                {...myList.cardProps({ anilistId: m.id, malId: m.idMal }, async () => ensureLocal(await getAnimeById(m.id)))}
              />
            ))}
          </Shelf>
        ))}

        {watchlist.length > 1 && (
          <section className="mx-4 flex flex-wrap items-center gap-4 rounded-card border border-border bg-bg-1 p-4 lg:mx-10">
            {surprise && (
              <button onClick={() => navigate(`/anime/${surprise.id}`)} title="Show details" className="h-[96px] w-[64px] shrink-0 overflow-hidden rounded-[4px] bg-bg-2">
                {surprise.cover_url && <img src={surprise.cover_url} alt="" className="h-full w-full object-cover" />}
              </button>
            )}
            <div className="min-w-0 flex-1">
              <p className="font-display text-lg font-bold text-text-1">{surprise ? displayTitle(surprise) : "Can't decide what to watch?"}</p>
              <p className="text-sm text-text-3">
                {surprise
                  ? [surprise.format, surprise.episodes_total ? `${surprise.episodes_total} eps` : '', surprise.season_year, surprise.mean_score ? `★ ${surprise.mean_score}%` : ''].filter(Boolean).join(' · ')
                  : surpriseEmpty ? 'Nothing on your watchlist is that short.' : `A random pick from the ${watchlist.length} shows on your watchlist.`}
              </p>
            </div>
            <select value={surpriseMax} onChange={e => {
              const max = Number(e.target.value)
              setSurpriseMax(max)
              if (surprise) rollSurprise(max); else setSurpriseEmpty(false) // a pick on screen may be too long for the new cap → pick again
            }} title="Longest show to pick"
              className="rounded-card border border-border bg-bg-0 px-3 py-1.5 text-sm text-text-1">
              <option value={0}>Any length</option>
              <option value={13}>Up to 13 episodes</option>
              <option value={26}>Up to 26 episodes</option>
            </select>
            {surprise && (
              <button onClick={() => navigate(watchPath(surprise, (surprise.entry?.progress ?? 0) + 1))}
                className="rounded-[4px] bg-accent px-5 py-2.5 text-sm font-bold uppercase text-white hover:bg-accent-hover">Watch</button>
            )}
            <button onClick={() => rollSurprise()}
              className={surprise ? 'rounded-[4px] border border-border px-5 py-2.5 text-sm font-bold uppercase text-text-2 hover:bg-bg-2' : 'rounded-[4px] bg-accent px-5 py-2.5 text-sm font-bold uppercase text-white hover:bg-accent-hover'}>
              {surprise ? 'Pick another' : 'Surprise me'}
            </button>
          </section>
        )}

        {watchlist.length > 0 && (
          <Shelf title="Your Watchlist" viewAll="/library?status=plan_to_watch">{watchlist.map(libraryPoster)}</Shelf>
        )}

        {season.length > 0 && (
          <Shelf title={`Popular in ${titleCase(sName)} ${year}`} subtitle="Airing this season" viewAll="/seasonal">
            {season.filter(unseen).sort((a, b) => (b.meanScore ?? 0) - (a.meanScore ?? 0)).slice(0, 24).map(mediaPoster)}
          </Shelf>
        )}

        {trending.length > 0 && <Shelf title="Trending Now">{trending.filter(unseen).map(mediaPoster)}</Shelf>}

        {recentlyFinished.length > 0 && (
          <Shelf title="Watch Again" subtitle="Recently completed" viewAll="/library?status=completed">{recentlyFinished.map(libraryPoster)}</Shelf>
        )}
      </div>
    </div>
  )
}

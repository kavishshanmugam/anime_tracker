import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { notInLibrary } from '@/lib/recommend'
import { useNavigate, useSearchParams } from 'react-router-dom'
import PosterCard from '@/components/PosterCard'
import EmptyState from '@/components/EmptyState'
import { SkeletonGrid } from '@/components/Skeleton'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { useDubs } from '@/hooks/useDubs'
import { getAnimeById, gqlRaw } from '@/lib/anilist'
import { getDubLists } from '@/lib/dubs'
import { anilistPath, ensureLocal } from '@/lib/watch'
import FilterPanel, { FilterChips } from '@/components/FilterPanel'
import { browseYearVars } from '@/lib/library'
import { MEDIA_LABEL, MEDIA_TABS, mediaTypeOf, parseMediaFilter } from '@/lib/media'
import { tmdbPath } from '@/lib/watch'
import TmdbSetup from '@/components/TmdbSetup'
import { originalTitle } from '@/lib/title'
import type { Anime, TmdbFail, TmdbList } from '@/types'

type TamilList = 'popular' | 'new' | 'upcoming' | 'tv'
/** Browse → Tamil: four TMDB lists of titles whose original language is Tamil (dated by their release in India). */
const TAMIL_ROWS: [TamilList, string][] = [['new', 'New Tamil releases'], ['upcoming', 'Coming soon in cinemas'], ['popular', 'Popular Tamil movies'], ['tv', 'Popular Tamil TV']]

const GENRES = ['Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music',
  'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller']
// AniList files these under tags rather than genres; they're offered in the same dropdown.
const THEMES = ['Isekai', 'Reincarnation', 'Time Travel', 'School', 'Military', 'Super Power', 'Video Games', 'Harem', 'Shounen', 'Seinen']

// Results per filter set, kept for the session so Back returns to the same list (incl. everything you loaded).
const resultCache = new Map<string, { items: any[]; page: number; hasNext: boolean; total: number | null }>()

const FORMATS: [string, string][] = [['TV', 'TV series'], ['MOVIE', 'Movie'], ['ONA', 'ONA'], ['OVA', 'OVA'], ['SPECIAL', 'Special'], ['TV_SHORT', 'TV short']]
const SCORES = [90, 80, 70, 60, 50]
const orUndefined = (list: string[]) => (list.length ? list : undefined)
const SORTS: [string, string][] = [['POPULARITY_DESC', 'Most popular'], ['SCORE_DESC', 'Highest rated'], ['TRENDING_DESC', 'Trending'], ['START_DATE_DESC', 'Newest'], ['TITLE_ROMAJI', 'A–Z']]

interface Media {
  id: number; idMal: number | null; title: { romaji: string; english: string | null }
  coverImage: { large: string; extraLarge: string | null }; description: string | null; meanScore: number | null
  genres: string[]; format: string | null; status: string | null; episodes: number | null; seasonYear: number | null
}

const QUERY = `query ($page: Int, $search: String, $genres: [String], $format: MediaFormat, $status: MediaStatus, $year: Int,
  $sort: [MediaSort], $malIn: [Int], $malNotIn: [Int], $tags: [String], $after: FuzzyDateInt, $before: FuzzyDateInt, $scoreOver: Int, $scoreUnder: Int) {
  Page(page: $page, perPage: 30) {
    pageInfo { hasNextPage total }
    media(type: ANIME, isAdult: false, search: $search, format: $format, status: $status, seasonYear: $year,
      sort: $sort, idMal_in: $malIn, idMal_not_in: $malNotIn, genre_in: $genres, tag_in: $tags,
      startDate_greater: $after, startDate_lesser: $before, averageScore_greater: $scoreOver, averageScore_lesser: $scoreUnder) {
      id idMal title { romaji english } coverImage { large extraLarge } description meanScore genres format status episodes seasonYear
    }
  }
}`

/**
 * Movies and TV shows from TMDB: search results when there is a query, otherwise trending this week (or popular, for one type).
 * `compact` = a short strip (the "All" view, above the anime catalogue). Nothing here is hidden for being anime:
 * ponytail: TMDB also lists anime, so a show can appear here and in the anime catalogue; no automatic matching.
 */
function TmdbBrowse({ type, q, compact, tamil, heading }: { type: 'movie' | 'tv' | ''; q: string; compact?: boolean; tamil?: TamilList; heading?: string }) {
  const navigate = useNavigate()
  const { toast } = useToast()
  const { entries, refresh } = useLibrary()
  const [kind, setKind] = useState<'trending' | 'popular'>('trending')
  const [items, setItems] = useState<Anime[]>([])
  const [page, setPage] = useState(1)
  const [hasNext, setHasNext] = useState(false)
  const [loading, setLoading] = useState(true)
  const [problem, setProblem] = useState<TmdbFail | null>(null)
  const [moreFailed, setMoreFailed] = useState<string | null>(null)
  const req = useRef(0)
  const keyOf = (m: Anime) => `${m.media_type}-${m.tmdb_id}`

  const load = useCallback(async (p: number) => {
    const id = ++req.current
    setLoading(true)
    const r: TmdbList | TmdbFail = await (tamil ? window.api.tmdb.tamil(tamil, p) : q ? window.api.tmdb.search(q, type, p) : window.api.tmdb.browse(type ? kind : 'trending', type, p))
      .catch(() => ({ ok: false as const, reason: 'network' as const, message: 'Could not reach TMDB' }))
    if (id !== req.current) return
    setLoading(false)
    // Only a failed first page replaces the grid; a failed "Load more" keeps what is loaded and offers a retry.
    if (!r.ok) { if (p === 1) { setProblem(r); setItems([]) } else setMoreFailed(r.message); return }
    setProblem(null); setMoreFailed(null)
    // TMDB can repeat a title on the next page: keep the first.
    setItems(prev => { const all = p === 1 ? r.items : [...prev, ...r.items]; return all.filter((m, i) => all.findIndex(x => keyOf(x) === keyOf(m)) === i) })
    setHasNext(r.hasNext)
    setPage(p)
  }, [type, q, kind, tamil])
  useEffect(() => { load(1) }, [load])

  const mine = useMemo(() => new Set(entries.filter(e => e.tmdb_id).map(keyOf)), [entries])
  const open = (m: Anime) => navigate(m.id ? `/anime/${m.id}` : tmdbPath(m.media_type as 'movie' | 'tv', m.tmdb_id!))
  const add = async (m: Anime) => {
    try {
      const r = await window.api.tmdb.ensure(m.media_type as 'movie' | 'tv', m.tmdb_id!)
      if (!r.ok) { toast(r.message); return }
      await window.api.db.upsertLibraryEntry({ anime_id: r.id, my_status: 'plan_to_watch', progress: 0, source: 'browse' })
      await refresh()
      toast(`Added "${m.title}" to your watchlist`)
    } catch { toast('Failed to add') }
  }

  const shown = compact ? items.slice(0, 14) : items
  return (
    <section className={compact ? 'mb-8' : ''}>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        {compact && <h2 className="font-display text-lg font-bold text-text-1">{heading ?? `Movies & TV${q ? '' : ' · trending this week'}`}</h2>}
        {!compact && !q && !tamil && (
          <select value={kind} onChange={e => setKind(e.target.value as 'trending' | 'popular')} className="rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1">
            <option value="trending">Trending this week</option>
            <option value="popular">Most popular</option>
          </select>
        )}
      </div>
      {problem ? <TmdbSetup problem={problem} className="py-2" />
        : loading && !items.length ? (compact ? <p className="py-2 text-sm text-text-3">Loading…</p> : <SkeletonGrid count={18} />)
        : !shown.length ? (compact ? <p className="py-2 text-sm text-text-3">No movies or TV shows match.</p> : <EmptyState title="Nothing matches" description="Try a different search." />)
        : (
          <>
            <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
              {shown.map(m => (
                <PosterCard key={keyOf(m)}
                  title={m.title} cover={m.cover_url} synopsis={m.synopsis} original={originalTitle(m)}
                  meta={[MEDIA_LABEL[mediaTypeOf(m)], m.season_year ? String(m.season_year) : '', m.mean_score ? `★ ${m.mean_score}%` : '']}
                  subtitle={mine.has(keyOf(m)) ? <span className="text-accent">In your lists</span> : [MEDIA_LABEL[mediaTypeOf(m)], m.season_year].filter(Boolean).join(' · ')}
                  onClick={() => open(m)}
                  onBookmark={mine.has(keyOf(m)) ? undefined : () => add(m)}
                  bookmarked={mine.has(keyOf(m))}
                />
              ))}
            </div>
            {!compact && hasNext && (
              <div className="mt-8 flex flex-col items-center gap-2">
                {moreFailed && !loading && <p className="text-sm text-text-3">{moreFailed}</p>}
                <button onClick={() => load(page + 1)} disabled={loading}
                  className="rounded-[4px] border border-border px-6 py-2.5 text-sm font-bold uppercase tracking-wide text-text-2 hover:bg-bg-1 disabled:opacity-50">
                  {loading ? 'Loading…' : moreFailed ? 'Try again' : 'Load more'}
                </button>
              </div>
            )}
          </>
        )}
      {/* TMDB's terms ask for this notice wherever their data is shown. */}
      {!problem && shown.length > 0 && <p className="mt-3 text-[11px] text-text-3">Movie and TV data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>}
    </section>
  )
}

/** Browse the whole AniList catalogue — no season needed — and, with a TMDB key, movies and TV shows. Filters persist in the URL. */
export default function BrowseAll() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const { entries, refresh } = useLibrary()
  const dubOf = useDubs()
  const [params, setParams] = useSearchParams()
  const cacheKey = params.toString()
  const cached = resultCache.get(cacheKey)
  const [items, setItems] = useState<Media[]>(cached?.items ?? [])
  const [page, setPage] = useState(cached?.page ?? 1)
  const [hasNext, setHasNext] = useState(cached?.hasNext ?? false)
  const [total, setTotal] = useState<number | null>(cached?.total ?? null)
  const [loading, setLoading] = useState(!cached)
  const [searchInput, setSearchInput] = useState(params.get('q') ?? '')
  const reqRef = useRef(0)

  const f = {
    q: params.get('q') ?? '', audio: params.get('audio') ?? '', status: params.get('status') ?? '',
    genre: params.get('genre') ?? '', format: params.get('format') ?? '', year: params.get('year') ?? '',
    yearTo: params.get('yearTo') ?? '', scoreMin: params.get('scoreMin') ?? '', scoreMax: params.get('scoreMax') ?? '',
    sort: params.get('sort') ?? 'POPULARITY_DESC',
  }
  // All / Anime / Movies / TV. Movies and TV come from TMDB (TmdbBrowse); the filters below are AniList's and apply to anime only.
  const tamil = params.get('type') === 'tamil'
  const type = parseMediaFilter(params.get('type'))
  const tmdbOnly = type === 'movie' || type === 'tv' || tamil
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params)
    if (v) next.set(k, v); else next.delete(k)
    setParams(next, { replace: true })
  }

  // `genre` holds one or more picks, comma-separated; AniList matches shows that have all of them.
  const picked = f.genre ? f.genre.split(',') : []

  const fetchPage = useCallback(async (p: number) => {
    const id = ++reqRef.current
    if (tmdbOnly) { setLoading(false); return } // no anime grid on the Movies / TV views: nothing to ask AniList
    setLoading(true)
    try {
      let malIn: number[] | undefined, malNotIn: number[] | undefined
      let status = f.status || undefined
      if (f.audio) {
        const { dubbed, incomplete } = await getDubLists()
        if (f.audio === 'dub') malIn = dubbed
        else if (f.audio === 'dub_complete') { const inc = new Set(incomplete); malIn = dubbed.filter(x => !inc.has(x)); status = 'FINISHED' }
        else if (f.audio === 'sub_only') malNotIn = dubbed
      }
      const data = await gqlRaw<{ Page: { pageInfo: { hasNextPage: boolean; total: number }; media: Media[] } }>(QUERY, {
        page: p, search: f.q || undefined, genres: orUndefined(picked.filter(g => !THEMES.includes(g))),
        tags: orUndefined(picked.filter(g => THEMES.includes(g))), format: f.format || undefined, status,
        ...browseYearVars(f.year, f.yearTo),
        // AniList can only filter (and sort) on averageScore; the cards show meanScore, which can differ by a point or two.
        scoreOver: f.scoreMin ? Number(f.scoreMin) - 1 : undefined, scoreUnder: f.scoreMax ? Number(f.scoreMax) + 1 : undefined,
        sort: f.q ? ['SEARCH_MATCH', f.sort] : [f.sort], malIn, malNotIn,
      })
      if (id !== reqRef.current) return
      setItems(prev => {
        const next = p === 1 ? data.Page.media : [...prev, ...data.Page.media]
        resultCache.set(cacheKey, { items: next, page: p, hasNext: data.Page.pageInfo.hasNextPage, total: data.Page.pageInfo.total })
        return next
      })
      setHasNext(data.Page.pageInfo.hasNextPage)
      setTotal(data.Page.pageInfo.total)
      setPage(p)
    } catch {
      if (id === reqRef.current && p === 1) setItems([])
    } finally {
      if (id === reqRef.current) setLoading(false)
    }
  }, [f.q, f.audio, f.status, f.genre, f.format, f.year, f.yearTo, f.scoreMin, f.scoreMax, f.sort, type]) // eslint-disable-line react-hooks/exhaustive-deps

  // Fresh filters → fetch; coming Back to the same filters → reuse what was already loaded.
  useEffect(() => {
    const hit = tmdbOnly ? undefined : resultCache.get(cacheKey)
    if (hit) { reqRef.current++; setItems(hit.items); setPage(hit.page); setHasNext(hit.hasNext); setTotal(hit.total); setLoading(false) }
    else fetchPage(1)
  }, [fetchPage]) // eslint-disable-line react-hooks/exhaustive-deps

  // Debounced search box.
  useEffect(() => {
    const t = setTimeout(() => { if (searchInput !== f.q) set('q', searchInput.trim()) }, 400)
    return () => clearTimeout(t)
  }, [searchInput]) // eslint-disable-line react-hooks/exhaustive-deps

  const isNew = useMemo(() => notInLibrary(entries), [entries])
  const inLists = { has: (m: { id: number; idMal?: number | null }) => !isNew(m.id, m.idMal) }
  const years = Array.from({ length: new Date().getFullYear() + 2 - 1970 }, (_, i) => new Date().getFullYear() + 1 - i)

  const addToWatchlist = async (m: Media) => {
    try {
      const id = await ensureLocal(await getAnimeById(m.id))
      await window.api.db.upsertLibraryEntry({ anime_id: id, my_status: 'plan_to_watch', progress: 0, source: 'browse' })
      await refresh()
      toast(`Added "${m.title.english ?? m.title.romaji}" to your watchlist`)
    } catch { toast('Failed to add') }
  }

  const sel = 'rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1'
  const filterCount = [f.audio, f.status, f.genre, f.format, f.year || f.yearTo, f.scoreMin || f.scoreMax].filter(Boolean).length

  return (
    <div>
      <div className="mb-6 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-3xl font-black text-text-1">Browse</h1>
          <div className="flex overflow-hidden rounded-card border border-border" role="group" aria-label="Type">
            {MEDIA_TABS.map(([value, label]) => (
              <button key={value} onClick={() => set('type', value)} aria-pressed={type === value}
                className={`px-3 py-1.5 text-sm font-semibold ${type === value && !tamil ? 'bg-accent text-white' : 'bg-bg-1 text-text-2 hover:text-text-1'}`}>{label}</button>
            ))}
            <button onClick={() => set('type', 'tamil')} aria-pressed={tamil} title="Tamil movies and TV shows"
              className={`border-l border-border px-3 py-1.5 text-sm font-semibold ${tamil ? 'bg-accent text-white' : 'bg-bg-1 text-text-2 hover:text-text-1'}`}>Tamil</button>
          </div>
          <input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="Search…"
            className="w-72 rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1 outline-none placeholder:text-text-3 focus:border-accent" />
          {!tmdbOnly && <span className="ml-auto text-xs text-text-3">{total != null ? `${total.toLocaleString()}${total >= 5000 ? '+' : ''} ${type ? 'results' : 'anime'}` : ''}</span>}
        </div>
        {!tmdbOnly && <div className="flex flex-wrap items-center gap-2">
          <select value={f.sort} onChange={e => set('sort', e.target.value)} className={sel}>
            {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <FilterPanel count={filterCount} clearable={filterCount > 0 || !!f.q} onClear={() => { setSearchInput(''); setParams(new URLSearchParams(), { replace: true }) }}>
            <FilterChips label="Genre" options={GENRES} value={picked} onChange={v => set('genre', v.join(','))} />
            <FilterChips label="Theme" options={THEMES} value={picked} onChange={v => set('genre', v.join(','))} />
            <select value={f.audio} onChange={e => set('audio', e.target.value)} className={sel}>
              <option value="">Sub & Dub</option>
              <option value="dub">Has English dub</option>
              <option value="dub_complete">Dub complete</option>
              <option value="sub_only">Sub only</option>
            </select>
            <select value={f.status} onChange={e => set('status', e.target.value)} className={sel} disabled={f.audio === 'dub_complete'}>
              <option value="">Airing & finished</option>
              <option value="FINISHED">Finished airing</option>
              <option value="RELEASING">Still airing</option>
              <option value="NOT_YET_RELEASED">Upcoming</option>
            </select>
            <select value={f.format} onChange={e => set('format', e.target.value)} className={sel}>
              <option value="">Any format</option>
              {FORMATS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select value={f.year} onChange={e => set('year', e.target.value)} className={sel} title="Year (or the first year of a range)">
              <option value="">Any year</option>
              {years.map(y => <option key={y} value={y}>{y}</option>)}
            </select>
            <select value={f.yearTo} onChange={e => set('yearTo', e.target.value)} className={sel} title="Last year of a range (leave empty for a single year)">
              <option value="">to…</option>
              {years.map(y => <option key={y} value={y}>to {y}</option>)}
            </select>
            <select value={f.scoreMin} onChange={e => set('scoreMin', e.target.value)} className={sel} title="AniList score, at least">
              <option value="">Min score</option>
              {SCORES.map(n => <option key={n} value={n}>★ {n}%+</option>)}
            </select>
            <select value={f.scoreMax} onChange={e => set('scoreMax', e.target.value)} className={sel} title="AniList score, at most">
              <option value="">Max score</option>
              {SCORES.map(n => <option key={n} value={n}>up to ★ {n}%</option>)}
            </select>
          </FilterPanel>
        </div>}
      </div>

      {/* Tamil: the four lists, or (with a search) ordinary TMDB search, which finds titles typed in English or in Tamil script. */}
      {tamil && !f.q && TAMIL_ROWS.map(([list, heading]) => <TmdbBrowse key={list} type="" q="" compact tamil={list} heading={heading} />)}
      {type !== 'anime' && (!tamil || f.q) && <TmdbBrowse type={tmdbOnly && !tamil ? type as 'movie' | 'tv' : ''} q={f.q} compact={!tmdbOnly} />}
      {!type && <h2 className="mb-3 font-display text-lg font-bold text-text-1">Anime</h2>}
      {tmdbOnly ? null : loading && page === 1 && items.length === 0 ? <SkeletonGrid count={18} /> : items.length === 0 ? (
        <EmptyState title="No anime match these filters" description="Try loosening a filter." />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {items.map(m => (
              <PosterCard key={m.id}
                title={m.title.english ?? m.title.romaji}
                cover={m.coverImage.extraLarge ?? m.coverImage.large}
                synopsis={m.description}
                meta={[m.format ?? '', m.episodes ? `${m.episodes} eps` : '', m.seasonYear ? String(m.seasonYear) : '', m.meanScore ? `★ ${m.meanScore}%` : '']}
                dub={dubOf(m.idMal, m.status)}
                subtitle={inLists.has(m) ? <span className="text-accent">In your lists</span>
                  : [m.status === 'RELEASING' ? 'Airing' : m.status === 'NOT_YET_RELEASED' ? 'Upcoming' : null, m.genres.slice(0, 2).join(' · ')].filter(Boolean).join(' · ')}
                onClick={() => navigate(anilistPath(m.id))}
                onBookmark={inLists.has(m) ? undefined : () => addToWatchlist(m)}
                bookmarked={inLists.has(m)}
              />
            ))}
          </div>
          {hasNext && (
            <div className="mt-8 flex justify-center">
              <button onClick={() => fetchPage(page + 1)} disabled={loading}
                className="rounded-[4px] border border-border px-6 py-2.5 text-sm font-bold uppercase tracking-wide text-text-2 hover:bg-bg-1 disabled:opacity-50">
                {loading ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

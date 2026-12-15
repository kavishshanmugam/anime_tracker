// Movies and TV shows: metadata from TMDB (API v3, the user's own free key).
// Everything runs in the main process so the key never reaches renderer code; the key is stored encrypted (safeStorage),
// like the AniList / MAL tokens. Nothing TMDB sends is trusted: every field is checked (type, range, length) before it
// becomes a row, and image paths only ever become https://image.tmdb.org URLs.
//
// Three parts: pure mapping (TMDB json → `anime` row, seasons → absolute episode numbers), a small client that takes its
// fetch as a parameter (tests stub it), and the IPC handlers.
import { previewFacts, videoLanguages } from './trailer'
import { ipcMain, net } from 'electron'
import { dec, enc } from './accounts'
import { batch, findTmdbRow, getAnimeRow, getAppState, getTmdbLibrary, replaceAiring, setAppState, upsertAnimeRow } from './database'

export type TmdbType = 'movie' | 'tv'
export type TamilList = 'popular' | 'new' | 'upcoming' | 'tv'
export const TAMIL_LISTS: TamilList[] = ['popular', 'new', 'upcoming', 'tv']

/** The `anime` columns a TMDB title fills (see ANIME_COLS in database.ts). mal_id / anilist_id are never set. */
export interface TmdbRow {
  media_type: TmdbType
  tmdb_id: number
  title: string
  title_en: null
  title_jp: string | null
  /** TMDB's original language (ISO 639-1: 'ta' = Tamil, 'en', 'ja', ...). Where a request goes and which audio plays first. */
  original_language: string | null
  cover_url: string | null
  banner_url: string | null
  episodes_total: number | null
  airing_status: 'FINISHED' | 'RELEASING' | 'NOT_YET_RELEASED' | 'CANCELLED'
  season_year: number | null
  studio: string | null
  genres: string | null
  synopsis: string | null
  mean_score: number | null
  format: 'MOVIE' | 'TV'
  duration: number | null
}

export interface SeasonEpisode { episode: number; name: string | null; air: string | null; still: string | null; runtime: number | null }
export interface SeasonData { season: number; episodes: SeasonEpisode[] }
/** One episode of a show in watch order. `number` is the absolute episode number progress is counted in (1 = first). */
export interface FlatEpisode extends SeasonEpisode { number: number; season: number }

// ---------------------------------------------------------------- validation

const IMAGES = 'https://image.tmdb.org/t/p/'
const MAX_ID = 1_000_000_000
const MAX_SEASONS = 200
const MAX_EPISODES_PER_SEASON = 3000

const text = (v: unknown, max: number): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const int = (v: unknown, min: number, max: number): number | null => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
/** A real calendar day 'YYYY-MM-DD' (TMDB sends '' for unknown). */
export function day(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(v)) return null
  const [y, m, d] = v.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  return y >= 1870 && y <= 2200 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? v : null
}
/** A TMDB file path ('/abc123.jpg') as a full image URL; anything that is not exactly such a path gives null. */
export const image = (p: unknown, size: 'w500' | 'w1280' | 'w300'): string | null =>
  typeof p === 'string' && /^\/[A-Za-z0-9_-]{1,100}\.(jpg|jpeg|png|webp)$/.test(p) ? IMAGES + size + p : null
const names = (v: unknown): string[] => Array.isArray(v) ? v.slice(0, 30).map(x => text(x?.name, 80)).filter((x): x is string => !!x) : []
/** vote_average is 0–10 (0 = no votes); rows store 0–100 like AniList's meanScore. */
const score = (v: unknown): number | null => typeof v === 'number' && v > 0 && v <= 10 ? Math.round(v * 10) : null
const year = (d: string | null) => d ? Number(d.slice(0, 4)) : null
/** Today as the user's local 'YYYY-MM-DD'. */
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
/**
 * TMDB's dates are the origin country's calendar dates, with no time or zone. Compared with the user's local day they
 * run early for anyone ahead of that country (a US Sunday-night episode is "out" all Sunday in Melbourne, a day before
 * it airs), so an episode / movie counts as out only from this many days after its listed date. Everything that asks
 * "is it out" goes through outDay: airedCount, scheduleRows (via airingAt), a movie's status fallback, notifications.
 * ponytail: one day late for viewers in the origin country; add real air times if a source for them turns up.
 */
export const OUT_AFTER_DAYS = 1
/** The local day from which a title with this listed date counts as out. */
export const outDay = (d: string): string => { const [y, m, dd] = d.split('-').map(Number); return localDay(new Date(y, m - 1, dd + OUT_AFTER_DAYS)) }
/**
 * Schedule time for a listed date: the start (00:00 local) of its outDay, as TMDB gives no time. This is the one "out"
 * instant: the main process compares days (outDay <= today), the renderer compares this stored time with now, and the
 * two agree at every moment (Up Next, the title page and the "is out" notification switch together).
 */
export const airingAt = (d: string): string => { const [y, m, dd] = outDay(d).split('-').map(Number); return new Date(y, m - 1, dd).toISOString() }

// ---------------------------------------------------------------- mapping

function base(raw: any, type: TmdbType, name: unknown, original: unknown) {
  const tmdb_id = int(raw?.id, 1, MAX_ID), title = text(name, 300) ?? text(original, 300)
  if (!tmdb_id || !title || raw.adult === true) return null
  const orig = text(original, 300)
  return {
    media_type: type, tmdb_id, title, title_en: null, title_jp: orig && orig !== title ? orig : null,
    // '' = asked, TMDB has no usable code (so the row is not fetched again just for this); null = never asked (older rows).
    original_language: typeof raw.original_language === 'string' && /^[a-z]{2}$/.test(raw.original_language) ? raw.original_language : '',
    cover_url: image(raw.poster_path, 'w500'), banner_url: image(raw.backdrop_path, 'w1280'),
    synopsis: text(raw.overview, 5000), mean_score: score(raw.vote_average),
  }
}

/**
 * India's cinema (else digital) release date, from /movie/{id}?append_to_response=release_dates: TMDB's own
 * release_date is the earliest anywhere (often an overseas premiere a day or more before India). Types: 2 limited
 * theatrical, 3 theatrical, 4 digital; the earliest date of the first kind that has one. null = India has none listed.
 */
export function indiaRelease(raw: any): string | null {
  const india = Array.isArray(raw?.release_dates?.results) ? raw.release_dates.results.find((r: any) => r?.iso_3166_1 === 'IN') : null
  const dates = Array.isArray(india?.release_dates) ? india.release_dates.slice(0, 50) : []
  for (const types of [[2, 3], [4]]) {
    const found = dates.filter((d: any) => types.includes(d?.type)).map((d: any) => day(typeof d.release_date === 'string' ? d.release_date.slice(0, 10) : null)).filter(Boolean).sort()
    if (found.length) return found[0]
  }
  return null
}

/** /movie/{id} → row (+ release date for the calendar). null = not usable. A Tamil movie is dated by its release in India (indiaRelease). */
export function mapMovie(raw: any, today = localDay()): { row: TmdbRow; release: string | null } | null {
  const b = base(raw, 'movie', raw?.title, raw?.original_title)
  if (!b) return null
  const inIndia = b.original_language === 'ta' ? indiaRelease(raw) : null
  const release = inIndia ?? day(raw.release_date), status = inIndia && raw.status !== 'Canceled' ? null : text(raw.status, 40) // India's date decides, not "Released" somewhere else
  const g = names(raw.genres)
  return {
    release,
    row: {
      ...b, media_type: 'movie', episodes_total: 1, format: 'MOVIE',
      // Statuses seen: Rumored, Planned, In Production, Post Production, Released, Canceled.
      // TMDB's own "Released" is authoritative (finished on the listed date, no extra day); outDay is only the fallback without a status.
      airing_status: status === 'Released' || (!status && !!release && outDay(release) <= today) ? 'FINISHED' : status === 'Canceled' ? 'CANCELLED' : 'NOT_YET_RELEASED',
      season_year: year(release), studio: names(raw.production_companies)[0] ?? null,
      genres: g.length ? JSON.stringify(g) : null, duration: int(raw.runtime, 1, 1000),
    },
  }
}

/** Regular seasons of a show (specials = season 0 are left out) with TMDB's episode count for each. */
export function seasonCounts(raw: any): { season: number; count: number }[] {
  const seen = new Set<number>(), out: { season: number; count: number }[] = []
  for (const s of Array.isArray(raw?.seasons) ? raw.seasons.slice(0, MAX_SEASONS * 2) : []) {
    const season = int(s?.season_number, 1, 10_000), count = int(s?.episode_count, 0, MAX_EPISODES_PER_SEASON)
    if (!season || count === null || seen.has(season) || out.length >= MAX_SEASONS) continue
    seen.add(season); out.push({ season, count })
  }
  return out.sort((a, b) => a.season - b.season)
}

/** /tv/{id} → row for the whole show. episodes_total here is the sum of the season counts; saveTitle() replaces it with the real episode list's length. */
export function mapTv(raw: any): { row: TmdbRow; seasons: { season: number; count: number }[] } | null {
  const b = base(raw, 'tv', raw?.name, raw?.original_name)
  if (!b) return null
  const seasons = seasonCounts(raw), listed = seasons.reduce((n, s) => n + s.count, 0)
  const status = text(raw.status, 40), first = day(raw.first_air_date)
  const aired = !!day(raw.last_episode_to_air?.air_date)
  const g = names(raw.genres)
  return {
    seasons,
    row: {
      ...b, media_type: 'tv', format: 'TV',
      episodes_total: listed || int(raw.number_of_episodes, 1, 100_000),
      // Statuses seen: Returning Series, Planned, In Production, Ended, Canceled, Pilot. Anything not over is "airing" once an episode is out.
      airing_status: status === 'Ended' ? 'FINISHED' : status === 'Canceled' ? 'CANCELLED' : aired ? 'RELEASING' : 'NOT_YET_RELEASED',
      season_year: year(first), studio: names(raw.networks)[0] ?? names(raw.production_companies)[0] ?? null,
      genres: g.length ? JSON.stringify(g) : null,
      duration: (Array.isArray(raw.episode_run_time) ? int(raw.episode_run_time[0], 1, 1000) : null) ?? int(raw.last_episode_to_air?.runtime, 1, 1000),
    },
  }
}

/** One entry of a search / trending / popular list → a row with what a card needs (no runtime, genres or studio). People and adult titles give null. */
export function mapListItem(raw: any, type?: TmdbType): TmdbRow | null {
  const t = type ?? raw?.media_type
  if (t !== 'movie' && t !== 'tv') return null
  const b = t === 'movie' ? base(raw, t, raw?.title, raw?.original_title) : base(raw, t, raw?.name, raw?.original_name)
  if (!b) return null
  return {
    ...b, media_type: t, format: t === 'movie' ? 'MOVIE' : 'TV', episodes_total: t === 'movie' ? 1 : null, airing_status: 'FINISHED',
    season_year: year(day(t === 'movie' ? raw.release_date : raw.first_air_date)), studio: null, genres: null, duration: null,
  }
}

export type BrowseKind = 'trending' | 'popular' | 'new' | 'upcoming' | 'genre'
export const BROWSE_KINDS: BrowseKind[] = ['trending', 'popular', 'new', 'upcoming', 'genre']
/** A list entry with what a card and the automatic picks need besides the row (never saved: only shown and scored). */
export type ListRow = TmdbRow & { release_date: string | null; votes: number | null; genre_ids: number[] }
export const listExtras = (raw: any) => ({
  release_date: day(raw?.release_date ?? raw?.first_air_date), votes: int(raw?.vote_count, 0, 100_000_000),
  // A list entry has genre_ids; a full title (/movie/{id}, a franchise's `ids`) has genres [{ id, name }].
  genre_ids: (Array.isArray(raw?.genre_ids) ? raw.genre_ids : Array.isArray(raw?.genres) ? raw.genres.map((g: any) => g?.id) : []).slice(0, 12).filter((g: unknown) => !!int(g, 1, 100_000)),
})

/** One source of a franchise (src/lib/collections.ts); ids as given there ("movie:11" for `ids`). */
export type CollectionSource = { kind: 'company' | 'collection' | 'keyword' | 'cast'; ids: number[] } | { kind: 'ids'; ids: string[] }
const TITLE_KEY = /^(movie|tv):(\d{1,10})$/
/** A collection page's order as TMDB /discover is asked for it (story order uses popularity; the page orders what it has). */
export type CollectionOrder = 'release' | 'newest' | 'popular'
export const COLLECTION_ORDERS: CollectionOrder[] = ['release', 'newest', 'popular']
// TMDB genres of shows that are not acting: talk, news, reality.
const NOT_ACTING = new Set([10767, 10763, 10764])
/**
 * An actor's credit that is a role of theirs: not playing themselves, not a cameo or special appearance, not a talk /
 * news / reality show. ponytail: by the character text TMDB has; an uncredited bit part with a name still counts.
 */
export const actedIn = (c: any): boolean => !!c && (c.media_type === 'movie' || c.media_type === 'tv')
  && !/\b(him|her|them)?self\b|cameo|special appearance/i.test(typeof c.character === 'string' ? c.character : '')
  && !(Array.isArray(c.genre_ids) && c.genre_ids.some((g: unknown) => NOT_ACTING.has(g as number)))
/** What the renderer sends, checked: known kinds, positive ids, at most 10 sources and 100 ids each. Anything else is dropped. */
export function checkSources(raw: unknown): CollectionSource[] {
  return (Array.isArray(raw) ? raw.slice(0, 10) : []).flatMap((s: any): CollectionSource[] => {
    const ids = Array.isArray(s?.ids) ? s.ids.slice(0, 100) : []
    if (s?.kind === 'ids') { const k = ids.filter((x: unknown) => typeof x === 'string' && TITLE_KEY.test(x)); return k.length ? [{ kind: 'ids', ids: k }] : [] }
    if (!['company', 'collection', 'keyword', 'cast'].includes(s?.kind)) return []
    const n = ids.filter((x: unknown) => !!int(x, 1, MAX_ID))
    return n.length ? [{ kind: s.kind, ids: n }] : []
  })
}

/** /tv/{id}/season/{n} → that season's episodes in order (one per episode number). */
export function mapSeason(raw: any, season: number): SeasonData {
  const byNumber = new Map<number, SeasonEpisode>()
  for (const e of Array.isArray(raw?.episodes) ? raw.episodes.slice(0, MAX_EPISODES_PER_SEASON) : []) {
    const episode = int(e?.episode_number, 0, 100_000)
    if (episode === null || byNumber.has(episode)) continue
    byNumber.set(episode, { episode, name: text(e.name, 300), air: day(e.air_date), still: image(e.still_path, 'w300'), runtime: int(e.runtime, 1, 1000) })
  }
  return { season, episodes: [...byNumber.values()].sort((a, b) => a.episode - b.episode) }
}

/**
 * Seasons → one list in watch order. An episode's absolute number is its position in this list, so it does not matter
 * whether a season is missing, whether numbering restarts each season or runs on, or whether numbers skip. Specials
 * (season 0) are not part of it.
 * ponytail: positions shift if TMDB later inserts an episode before ones already watched (rare); progress is not re-mapped.
 */
export function flattenSeasons(seasons: SeasonData[]): FlatEpisode[] {
  const out: FlatEpisode[] = []
  for (const s of [...seasons].filter(x => x.season >= 1).sort((a, b) => a.season - b.season))
    for (const e of s.episodes) out.push({ ...e, season: s.season, number: out.length + 1 })
  return out
}
/** SxxEyy → absolute number (null when the show has no such episode). */
export const absoluteOf = (flat: FlatEpisode[], season: number, episode: number): number | null =>
  flat.find(e => e.season === season && e.episode === episode)?.number ?? null
/** Absolute number → { season, episode } (null when out of range). */
export const seasonEpisodeOf = (flat: FlatEpisode[], n: number): { season: number; episode: number } | null => {
  const e = Number.isInteger(n) ? flat[n - 1] : undefined
  return e ? { season: e.season, episode: e.episode } : null
}
/** Absolute number of the latest episode that is out (0 = none). Episodes without a date count as not out. */
export const airedCount = (flat: FlatEpisode[], today = localDay()): number =>
  flat.reduce((n, e) => e.air && outDay(e.air) <= today ? e.number : n, 0)
/** Airing-schedule rows for a show: the latest episode that is out, and every dated one still to come. */
export function scheduleRows(flat: FlatEpisode[], today = localDay(), max = 200): { episode: number; airing_at: string }[] {
  const last = flat[airedCount(flat, today) - 1]
  return [...(last ? [last] : []), ...flat.filter(e => e.air && outDay(e.air) > today)].slice(0, max).map(e => ({ episode: e.number, airing_at: airingAt(e.air!) }))
}

// ---------------------------------------------------------------- client

export type TmdbFailure = 'no-key' | 'bad-key' | 'not-found' | 'rate-limit' | 'network' | 'bad-response'
export class TmdbError extends Error { constructor(public reason: TmdbFailure, message: string) { super(message) } }

type FetchLike = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>
const CACHE_MS = 10 * 60_000
const page1 = (p: unknown) => int(p, 1, 500) ?? 1

/** `fetch` and `key` are parameters so tests can stub them. Answers are cached for ten minutes, like the AniList helpers' session caches. */
export function createTmdb(deps: { fetch: FetchLike; key: () => string | null; now?: () => number }) {
  const now = deps.now ?? Date.now
  const cache = new Map<string, { at: number; data: any }>()

  async function get(path: string, params: Record<string, string | number> = {}): Promise<any> {
    const key = deps.key()
    if (!key) throw new TmdbError('no-key', 'Add a TMDB API key in Settings first')
    const url = new URL('https://api.themoviedb.org/3' + path)
    for (const [k, v] of Object.entries({ language: 'en-US', ...params })) url.searchParams.set(k, String(v))
    const id = url.toString() // without the key
    const hit = cache.get(id)
    if (hit && now() - hit.at < CACHE_MS) return hit.data
    // A v3 key goes in the query string; the long "API Read Access Token" (a JWT) goes in the Authorization header.
    const bearer = key.length > 60 && key.split('.').length === 3
    if (!bearer) url.searchParams.set('api_key', key)
    let res: Awaited<ReturnType<FetchLike>>
    try {
      res = await deps.fetch(url.toString(), { headers: { Accept: 'application/json', ...(bearer ? { Authorization: `Bearer ${key}` } : {}) }, signal: AbortSignal.timeout(10_000) })
    } catch { throw new TmdbError('network', 'Could not reach TMDB') } // the original error can contain the URL, and with it the key
    if (res.status === 401) throw new TmdbError('bad-key', 'TMDB did not accept the API key')
    if (res.status === 404) throw new TmdbError('not-found', 'TMDB has no such title')
    if (res.status === 429) throw new TmdbError('rate-limit', 'TMDB is rate-limiting requests — try again in a moment')
    if (!res.ok) throw new TmdbError('network', `TMDB HTTP ${res.status}`)
    const data = await res.json().catch(() => null)
    if (!data || typeof data !== 'object') throw new TmdbError('bad-response', 'TMDB sent an answer Home Media does not understand')
    if (cache.size >= 300) cache.delete(cache.keys().next().value!)
    cache.set(id, { at: now(), data })
    return data
  }

  const list = (data: any, type?: TmdbType, max = 40) => {
    if (!Array.isArray(data.results)) throw new TmdbError('bad-response', 'TMDB sent an answer Home Media does not understand')
    const items = (data.results as any[]).slice(0, max).flatMap((r): ListRow[] => { const row = mapListItem(r, type); return row ? [{ ...row, ...listExtras(r) }] : [] })
    return { items, hasNext: (int(data.page, 1, 500) ?? 1) < Math.min(int(data.total_pages, 0, 1_000_000) ?? 0, 500) }
  }
  const plus = (today: string, n: number) => { const [y, m, d] = today.split('-').map(Number); return localDay(new Date(y, m - 1, d + n)) }

  return {
    /**
     * The pop-out card's extras for one title: runtime / seasons, genres and the trailer to play (electron/trailer.ts).
     * Asked on hover only; cached like every answer here. Videos in English, untagged and the title's own language.
     */
    preview: async (type: TmdbType, id: number) => {
      const raw = await get(`/${type}/${id}`)
      const videos = await get(`/${type}/${id}/videos`, { include_video_language: videoLanguages(raw.original_language) }).catch(() => null)
      return previewFacts({ ...raw, videos }, type)
    },
    /** A cheap request that fails with 'bad-key' when the key is wrong. */
    check: () => get('/configuration').then(() => true),
    /** type '' = movies and TV together (/search/multi). */
    search: async (query: string, type: TmdbType | '' = '', page = 1) =>
      list(await get(`/search/${type || 'multi'}`, { query: query.trim().slice(0, 200), include_adult: 'false', page: page1(page) }), type || undefined),
    /**
     * Trending this week (type '' = movies and TV together), or, for one type: popular, new (movies in cinemas now /
     * shows with an episode this week), upcoming (movies out in the next six months), or one genre (`genre`: TMDB's id).
     */
    browse: async (kind: BrowseKind, type: TmdbType | '' = '', page = 1, genre?: number, today = localDay()) => {
      if (kind === 'trending') return list(await get(`/trending/${type || 'all'}/week`, { page: page1(page) }), type || undefined)
      if (!type) throw new TmdbError('not-found', 'That list is for movies or for TV, not for both together')
      if (kind === 'popular') return list(await get(`/${type}/popular`, { page: page1(page) }), type)
      // Owner's languages: new and upcoming movies are Tamil or English only ('|' = either).
      if (kind === 'new' && type === 'movie') return list(await get('/discover/movie', { with_original_language: 'en|ta', 'primary_release_date.gte': plus(today, -45), 'primary_release_date.lte': today, with_release_type: '3|2', sort_by: 'popularity.desc', include_adult: 'false', page: page1(page) }), 'movie')
      if (kind === 'new') return list(await get('/tv/on_the_air', { page: page1(page) }), type)
      if (kind === 'upcoming') {
        if (type !== 'movie') throw new TmdbError('not-found', 'Upcoming is listed for movies')
        return list(await get('/discover/movie', { with_original_language: 'en|ta', 'primary_release_date.gte': plus(today, 1), 'primary_release_date.lte': plus(today, 180), sort_by: 'popularity.desc', include_adult: 'false', page: page1(page) }), 'movie')
      }
      const g = int(genre, 1, 100_000)
      if (!g) throw new TmdbError('not-found', 'No such genre')
      return list(await get(`/discover/${type}`, { with_genres: g, sort_by: 'popularity.desc', 'vote_count.gte': 50, include_adult: 'false', page: page1(page) }), type)
    },
    /** TMDB's recommendations for a title (or its "similar" titles): what automatic picks and "Because you liked" start from. */
    related: async (type: TmdbType, id: number, which: 'recommendations' | 'similar') => list(await get(`/${type}/${id}/${which}`, { page: 1 }), type),
    /**
     * Tamil lists (original language 'ta', TMDB's /discover). Dated in India (`region=IN`, which makes the release_date
     * filters use India's dates): new = cinema or digital release in the last 60 days, upcoming = cinema release in the
     * next 180 days. All by popularity.
     */
    tamil: async (kind: TamilList, page = 1, today = localDay()) => {
      const p = (n: number) => plus(today, n)
      const common = { with_original_language: 'ta', sort_by: 'popularity.desc', include_adult: 'false', page: page1(page) }
      if (kind === 'tv') return list(await get('/discover/tv', common), 'tv')
      const dated: Record<string, string> = kind === 'new' ? { region: 'IN', with_release_type: '3|2|4', 'release_date.gte': p(-60), 'release_date.lte': today }
        : kind === 'upcoming' ? { region: 'IN', with_release_type: '3|2', 'release_date.gte': p(1), 'release_date.lte': p(180) } : {}
      return list(await get('/discover/movie', { ...common, ...dated }), 'movie')
    },
    /**
     * One page of a franchise's titles: every source merged, each title once (the first source that has it wins, so
     * `ids` listed first keep their full data). Complete sources come whole on page 1: `ids` (a title TMDB no longer
     * has is left out), collections, and an actor's own acting credits (combined_credits, cast only: no appearances
     * as themselves, cameos or talk / news / reality shows). Companies and keywords are TMDB /discover lists, page
     * `page` of each (20 a page), in the order asked for (`sort`: release = oldest first, newest, popular), only movies
     * or only shows when `only` says so; companies leave out titles with fewer than 20 (movies) / 10 (shows) votes,
     * TMDB's stubs (featurettes, placeholders). `hasNext`: a discover list has more pages. `total`: titles in the
     * whole franchise by type (TMDB's total_results plus the complete sources, less what page 1 shows they share).
     * ponytail: total can overcount titles a complete source shares with a discover page after page 1 (no franchise here does).
     */
    collection: async (sources: CollectionSource[], page = 1, sort: CollectionOrder = 'popular', only: TmdbType | '' = '') => {
      const out = new Map<string, ListRow>()
      const add = (rows: ListRow[]) => { for (const r of rows) { const k = `${r.media_type}:${r.tmdb_id}`; if (!out.has(k)) out.set(k, r) } }
      const want = (t: string) => !only || only === t
      const total = { movie: 0, tv: 0 }
      let hasNext = false
      const discover: { type: TmdbType; params: Record<string, string | number> }[] = []
      for (const s of sources) {
        if (s.kind === 'company' || s.kind === 'keyword') {
          const by = { [s.kind === 'company' ? 'with_companies' : 'with_keywords']: s.ids.join('|') }
          for (const type of ['movie', 'tv'] as TmdbType[]) if (want(type)) discover.push({ type, params: {
            ...by, include_adult: 'false', 'vote_count.gte': s.kind === 'keyword' ? 0 : type === 'movie' ? 20 : 10,
            sort_by: sort === 'popular' ? 'popularity.desc' : `${type === 'movie' ? 'primary_release_date' : 'first_air_date'}.${sort === 'release' ? 'asc' : 'desc'}`,
          } })
          continue
        }
        if (page > 1) continue
        if (s.kind === 'ids') {
          for (let i = 0; i < s.ids.length; i += 8) {
            const got = await Promise.all(s.ids.slice(i, i + 8).map(async k => {
              const [, type, id] = TITLE_KEY.exec(k)!
              try { const raw = await get(`/${type}/${id}`); const row = mapListItem(raw, type as TmdbType); return row ? [{ ...row, ...listExtras(raw) }] : [] }
              catch (e) { if (e instanceof TmdbError && e.reason === 'not-found') return []; throw e }
            }))
            add(got.flat())
          }
        } else if (s.kind === 'collection') {
          for (const id of s.ids) add(list({ results: (await get(`/collection/${id}`)).parts }, 'movie', 500).items)
        } else {
          for (const id of s.ids) {
            const cast = (await get(`/person/${id}/combined_credits`)).cast
            if (!Array.isArray(cast)) throw new TmdbError('bad-response', 'TMDB sent an answer Home Media does not understand')
            add(list({ results: cast.filter(actedIn) }, undefined, 2000).items)
          }
        }
      }
      const complete = [...out.keys()]
      for (const d of discover) {
        const path = `/discover/${d.type}`, first = await get(path, { ...d.params, page: 1 })
        const pages = Math.min(int(first.total_pages, 0, 1_000_000) ?? 0, 500)
        const onFirst = list(first, d.type).items
        // Page 1 is always read (cached): its totals, and which complete-source titles it repeats.
        total[d.type] += (int(first.total_results, 0, 100_000_000) ?? 0) - onFirst.filter(r => complete.includes(`${r.media_type}:${r.tmdb_id}`)).length
        if (page <= pages) add(page === 1 ? onFirst : list(await get(path, { ...d.params, page }), d.type).items)
        if (page < pages) hasNext = true
      }
      for (const k of complete) total[k.startsWith('movie') ? 'movie' : 'tv']++
      return { items: [...out.values()].filter(r => want(r.media_type)), hasNext, total: { movie: want('movie') ? total.movie : 0, tv: want('tv') ? total.tv : 0 } }
    },
    /**
     * "Starring …": the actor who is in the most of these titles (each title's top 8 billed cast; at least 2 titles),
     * and their most popular movies. null when no one is in two of them.
     */
    starring: async (titles: { type: TmdbType; id: number }[]) => {
      const count = new Map<number, { name: string; n: number }>()
      for (let i = 0; i < titles.length; i += 8) {
        const credits = await Promise.all(titles.slice(i, i + 8).map(t => get(`/${t.type}/${t.id}/credits`).catch(() => null)))
        for (const c of credits) for (const p of Array.isArray(c?.cast) ? c.cast.slice(0, 8) : []) {
          const id = int(p?.id, 1, MAX_ID), name = text(p?.name, 200)
          if (id && name) count.set(id, { name, n: (count.get(id)?.n ?? 0) + 1 })
        }
      }
      const top = [...count.entries()].sort((a, b) => b[1].n - a[1].n)[0]
      if (!top || top[1].n < 2) return null
      const r = list(await get('/discover/movie', { with_cast: top[0], sort_by: 'popularity.desc', include_adult: 'false', page: 1 }), 'movie')
      return { person: { id: top[0], name: top[1].name }, items: r.items }
    },
    movie: async (id: number) => {
      const m = mapMovie(await get(`/movie/${id}`, { append_to_response: 'release_dates' }))
      if (!m) throw new TmdbError('bad-response', 'TMDB sent a movie Home Media cannot use')
      return m
    },
    tv: async (id: number) => {
      const t = mapTv(await get(`/tv/${id}`))
      if (!t) throw new TmdbError('bad-response', 'TMDB sent a show Home Media cannot use')
      return t
    },
    season: async (id: number, season: number) => mapSeason(await get(`/tv/${id}/season/${season}`), season),
    /** A show's TheTVDB id (what Sonarr knows it by), or null when TMDB lists none. Only asked for once a home server is set up. */
    tvdbId: async (id: number) => int((await get(`/tv/${id}/external_ids`)).tvdb_id, 1, MAX_ID),
    clear: () => cache.clear(),
  }
}
export type Tmdb = ReturnType<typeof createTmdb>

// ---------------------------------------------------------------- saving a title (database)

const seasonsKey = (tmdbId: number) => `tmdb_tv_${tmdbId}`
/** The season data saved for a show (what SxxEyy labels and absolute numbers are derived from). */
export function loadSeasons(tmdbId: number): SeasonData[] {
  try {
    const v = JSON.parse(getAppState(seasonsKey(tmdbId)) ?? 'null')
    // Checked again on the way out: this text can come from an imported backup file, not only from saveTitle.
    return (Array.isArray(v?.seasons) ? v.seasons.slice(0, MAX_SEASONS) : []).flatMap((s: any): SeasonData[] => {
      const season = int(s?.season, 0, 10_000)
      if (season === null || !Array.isArray(s.episodes)) return []
      return [{ season, episodes: s.episodes.slice(0, MAX_EPISODES_PER_SEASON).flatMap((e: any): SeasonEpisode[] => {
        const episode = int(e?.episode, 0, 100_000)
        return episode === null ? [] : [{ episode, name: text(e.name, 300), air: day(e.air), runtime: int(e.runtime, 1, 1000),
          still: typeof e.still === 'string' && e.still.startsWith(IMAGES + 'w300/') ? image(e.still.slice((IMAGES + 'w300').length), 'w300') : null }]
      }) }]
    })
  } catch { return [] }
}

/**
 * Fetch a title from TMDB and write it: the row, for a show its seasons (only the ones that are new, changed in length,
 * or still running are fetched again) and the airing-schedule rows the calendar and Up Next read. Returns the local row id.
 * Nothing is written unless everything needed was fetched.
 */
export async function saveTitle(api: Tmdb, type: TmdbType, tmdbId: number, today = localDay()): Promise<number> {
  if (type === 'movie') {
    const { row, release } = await api.movie(tmdbId)
    return batch(() => {
      const id = upsertAnimeRow(row)
      replaceAiring(id, release ? [{ episode: 1, airing_at: airingAt(release) }] : []) // a withdrawn release date goes away too
      return id
    })
  }
  const { row, seasons } = await api.tv(tmdbId)
  const cached = new Map(loadSeasons(tmdbId).map(s => [s.season, s]))
  const latest = seasons[seasons.length - 1]?.season
  const data: SeasonData[] = []
  // ponytail: one request per season, four at a time; fine for TMDB's limits (~40 requests / second).
  for (let i = 0; i < seasons.length; i += 4) {
    data.push(...await Promise.all(seasons.slice(i, i + 4).map(async s => {
      const have = cached.get(s.season)
      // Also stale: any episode still undated or not yet out when cached — its date, name and still can change until it airs.
      const stale = !have || have.episodes.length !== s.count || (s.season === latest && row.airing_status !== 'FINISHED' && row.airing_status !== 'CANCELLED')
        || have.episodes.some(e => !e.air || outDay(e.air) > today)
      if (!stale) return have
      try { return await api.season(tmdbId, s.season) } catch (e) { if (have) return have; throw e }
    })))
  }
  const flat = flattenSeasons(data)
  if (flat.length) row.episodes_total = flat.length
  if (!row.duration) { // no show-level runtime: the middle episode runtime
    const times = flat.map(e => e.runtime).filter((x): x is number => !!x).sort((a, b) => a - b)
    row.duration = times[Math.floor(times.length / 2)] ?? null
  }
  if (row.airing_status === 'NOT_YET_RELEASED' && airedCount(flat, today) > 0) row.airing_status = 'RELEASING'
  return batch(() => {
    const id = upsertAnimeRow(row)
    setAppState(seasonsKey(tmdbId), JSON.stringify({ at: Date.now(), seasons: data }))
    replaceAiring(id, scheduleRows(flat, today)) // replaced, not merged: an episode TMDB removed must not stay in the calendar
    return id
  })
}

const sqlTime = (s: unknown) => typeof s === 'string' ? Date.parse(s.replace(' ', 'T') + 'Z') : NaN
const olderThan = (row: any, ms: number) => !(Date.now() - sqlTime(row?.updated_at) < ms)

/** Local row id for a TMDB title: the saved row when there is a recent one, otherwise fetched and saved. A failed refresh keeps the saved row. */
export async function ensureTitle(api: Tmdb, type: TmdbType, tmdbId: number): Promise<number> {
  const row = findTmdbRow(type, tmdbId)
  // A row saved before the original language was kept is fetched once more (requests and audio choice use it).
  if (row && !olderThan(row, 24 * 3_600_000) && row.original_language != null && (type === 'movie' || loadSeasons(tmdbId).length)) return row.id
  try { return await saveTitle(api, type, tmdbId) } catch (e) { if (row) return row.id; throw e }
}

/**
 * Refresh the movies and shows in the library that can still change (not finished / cancelled), at most once every
 * six hours each: new episodes, air dates, release dates. Returns what is out today.
 */
export async function syncLibrary(api: Tmdb, today = localDay()): Promise<{ synced: number; notifications: { title: string; body: string; animeId: number }[] }> {
  let synced = 0
  const notifications: { title: string; body: string; animeId: number }[] = []
  // "Is out" is told once per episode across syncs and restarts (key → the day told; a week kept).
  let told: Record<string, string> = {}
  try { const v = JSON.parse(getAppState('tmdb_episode_alerts') ?? '{}'); if (v && typeof v === 'object' && !Array.isArray(v)) told = v } catch { /* */ }
  const weekAgo = localDay(new Date(Date.now() - 7 * 86_400_000))
  for (const k of Object.keys(told)) if (!(String(told[k]) >= weekAgo)) delete told[k]
  let langChecks = 0
  for (const r of getTmdbLibrary()) {
    // Rows saved before the original language was kept learn it once, finished or not (Tamil folders, Tamil audio);
    // 25 a run so a big old library is caught up over a few syncs without a burst of requests.
    const noLang = r.original_language == null && langChecks < 25
    if (noLang) langChecks++
    else if (r.airing_status === 'FINISHED' || r.airing_status === 'CANCELLED' || !olderThan(r, 6 * 3_600_000)) continue
    try {
      await saveTitle(api, r.media_type, r.tmdb_id, today)
      synced++
      if (r.my_status === 'dropped') continue
      if (r.media_type === 'movie') {
        // ponytail: the release date is read back from nowhere — a movie only notifies on the sync that sees it turn Released.
        if (r.airing_status === 'NOT_YET_RELEASED' && getAnimeRow(r.id)?.airing_status === 'FINISHED') notifications.push({ title: 'Now released', body: `${r.title} is out`, animeId: r.id })
      } else for (const e of flattenSeasons(loadSeasons(r.tmdb_id))) {
        const k = `${r.id}-${e.number}`
        if (!e.air || outDay(e.air) !== today || e.number <= (r.progress ?? 0) || k in told) continue
        told[k] = today
        notifications.push({ title: 'New Episode', body: `${r.title} S${String(e.season).padStart(2, '0')}E${String(e.episode).padStart(2, '0')} is out`, animeId: r.id })
      }
    } catch (e) {
      // No key, a rejected key, rate limiting, no connection: the rest would fail the same way. Only a problem with this one title goes on to the next.
      if (!(e instanceof TmdbError) || (e.reason !== 'not-found' && e.reason !== 'bad-response')) break
    }
  }
  setAppState('tmdb_episode_alerts', JSON.stringify(told))
  return { synced, notifications }
}

// ---------------------------------------------------------------- IPC

const KEY = 'tmdb'
// The decrypted key is kept for as long as the stored row is the same text (saving a key changes it).
let keyCache: { raw: string | null; key: string | null } | null = null
function loadKey(): string | null {
  const raw = getAppState(KEY)
  if (keyCache?.raw === raw) return keyCache.key
  let key: string | null = null
  try { key = dec(JSON.parse(raw ?? '{}').key) || null } catch { /* none */ }
  keyCache = { raw, key }
  return key
}

export function registerTmdbHandlers() {
  const api = createTmdb({ fetch: (url, init) => net.fetch(url, init), key: loadKey })
  const fail = (e: unknown) => ({ ok: false as const, reason: e instanceof TmdbError ? e.reason : 'network' as TmdbFailure, message: e instanceof TmdbError ? e.message : 'Something went wrong talking to TMDB' })
  const typeOf = (t: unknown): TmdbType | '' => t === 'movie' || t === 'tv' ? t : ''
  const item = (r: TmdbRow) => ({ id: findTmdbRow(r.media_type, r.tmdb_id)?.id ?? 0, ...r }) // id 0 = not saved yet

  ipcMain.handle('tmdb:status', () => ({ hasKey: !!loadKey() }))
  // Saves the key (empty = remove it). A key TMDB rejects is not kept; one that could not be checked (offline) is.
  ipcMain.handle('tmdb:setKey', async (_e, value: unknown) => {
    const key = typeof value === 'string' ? value.trim() : ''
    if (key && !/^[A-Za-z0-9._-]{16,600}$/.test(key)) return { ok: false, hasKey: !!loadKey(), message: 'That does not look like a TMDB API key' }
    setAppState(KEY, JSON.stringify(key ? { key: enc(key) } : {}))
    api.clear()
    if (!key) return { ok: true, hasKey: false, message: 'TMDB key removed' }
    try { await api.check(); return { ok: true, hasKey: true, message: 'TMDB key saved — movies and TV shows are on' } } catch (e) {
      if (e instanceof TmdbError && e.reason === 'bad-key') { setAppState(KEY, '{}'); return { ok: false, hasKey: false, message: 'TMDB did not accept that key — check it and paste it again' } }
      return { ok: true, hasKey: true, message: 'TMDB key saved, but it could not be checked right now (offline?)' }
    }
  })
  ipcMain.handle('tmdb:search', async (_e, query: unknown, type: unknown, page: unknown) => {
    if (typeof query !== 'string' || !query.trim()) return { ok: true as const, items: [], hasNext: false }
    try { const r = await api.search(query, typeOf(type), page as number); return { ok: true as const, items: r.items.map(item), hasNext: r.hasNext } } catch (e) { return fail(e) }
  })
  ipcMain.handle('tmdb:browse', async (_e, kind: unknown, type: unknown, page: unknown, genre: unknown) => {
    try { const r = await api.browse(BROWSE_KINDS.includes(kind as BrowseKind) ? kind as BrowseKind : 'trending', typeOf(type), page as number, genre as number); return { ok: true as const, items: r.items.map(item), hasNext: r.hasNext } } catch (e) { return fail(e) }
  })
  ipcMain.handle('tmdb:related', async (_e, type: unknown, id: unknown, which: unknown) => {
    const t = typeOf(type), n = int(id, 1, MAX_ID)
    if (!t || !n) return { ok: false as const, reason: 'not-found' as TmdbFailure, message: 'Not a TMDB title' }
    try { const r = await api.related(t, n, which === 'similar' ? 'similar' : 'recommendations'); return { ok: true as const, items: r.items.map(item), hasNext: false } } catch (e) { return fail(e) }
  })
  ipcMain.handle('tmdb:tamil', async (_e, kind: unknown, page: unknown) => {
    if (!TAMIL_LISTS.includes(kind as TamilList)) return { ok: false as const, reason: 'not-found' as TmdbFailure, message: 'No such list' }
    try { const r = await api.tamil(kind as TamilList, page as number); return { ok: true as const, items: r.items.map(item), hasNext: r.hasNext } } catch (e) { return fail(e) }
  })
  ipcMain.handle('tmdb:collection', async (_e, sources: unknown, page: unknown, sort: unknown, only: unknown) => {
    try {
      const r = await api.collection(checkSources(sources), page1(page), COLLECTION_ORDERS.includes(sort as CollectionOrder) ? sort as CollectionOrder : 'popular', typeOf(only))
      return { ok: true as const, items: r.items.map(item), hasNext: r.hasNext, total: r.total }
    } catch (e) { return fail(e) }
  })
  // Up to 20 finished titles of the library → the actor in most of them and their movies (null: no one stands out).
  ipcMain.handle('tmdb:starring', async (_e, titles: unknown) => {
    const t = (Array.isArray(titles) ? titles.slice(0, 20) : []).flatMap((x: any) => { const type = typeOf(x?.type), id = int(x?.id, 1, MAX_ID); return type && id ? [{ type, id }] : [] })
    try { const r = t.length ? await api.starring(t) : null; return r ? { ok: true as const, person: r.person, items: r.items.map(item), hasNext: false } : { ok: true as const, person: null, items: [], hasNext: false } } catch (e) { return fail(e) }
  })
  ipcMain.handle('tmdb:preview', async (_e, type: unknown, id: unknown) => {
    const t = typeOf(type), n = int(id, 1, MAX_ID)
    if (!t || !n || !loadKey()) return null
    try { return await api.preview(t, n) } catch { return null }
  })
  ipcMain.handle('tmdb:ensure', async (_e, type: unknown, id: unknown) => {
    const t = typeOf(type), n = int(id, 1, MAX_ID)
    if (!t || !n) return { ok: false as const, reason: 'not-found' as TmdbFailure, message: 'Not a TMDB title' }
    try { return { ok: true as const, id: await ensureTitle(api, t, n) } } catch (e) { return fail(e) }
  })
  // Episodes of a saved TV show (by local row id), in watch order. Fetched once if the show has no season data yet.
  ipcMain.handle('tmdb:episodes', async (_e, animeId: unknown) => {
    const row = int(animeId, 1, Number.MAX_SAFE_INTEGER) ? getAnimeRow(animeId as number) : null
    if (row?.media_type !== 'tv' || !row.tmdb_id) return []
    if (!loadSeasons(row.tmdb_id).length) await saveTitle(api, 'tv', row.tmdb_id).catch(() => {})
    return flattenSeasons(loadSeasons(row.tmdb_id)).map(e => ({ number: e.number, season: e.season, episode: e.episode, title: e.name, thumbnail: e.still, airAt: e.air ? Date.parse(airingAt(e.air)) : null }))
  })
  let syncing: ReturnType<typeof syncLibrary> | null = null
  ipcMain.handle('tmdb:sync', () => loadKey() ? syncing ??= syncLibrary(api).finally(() => { syncing = null }) : { synced: 0, notifications: [] })
  return api // the home-server module asks it for TVDB ids
}

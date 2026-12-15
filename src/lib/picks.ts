// Automatic picks ("picked for you"): new and upcoming Tamil and English movies that fit what you like, requested from
// Radarr by themselves. Free and local: no AI service, only your library and TMDB's public lists.
//
// How a movie is chosen:
//   candidates — TMDB's recommendations for the movies / shows you liked most (rated 7+, finished, rewatched: the same
//                taste weights as anime recommendations), plus the new and upcoming lists (all, and Tamil);
//   kept       — a movie whose original language is Tamil or English, out in the last 120 days or in the next 180,
//                rated at least `minRating` by at least `minVotes` TMDB users, and never asked for, removed, said
//                "Not interested" to or already in your lists or on the server;
//   scored     — how many liked titles point to it, how well its genres match your taste, your share of Tamil titles
//                (for a Tamil movie; English the rest) and its rating; a score under PICK_MIN is never picked.
// Safeguards (the server's disk is small): off until switched on in Settings → Home server, at most `perWeek` picks in
// any seven days, at most one run a day (the last run is saved, so restarts do not run it again).
import { tasteProfile, tasteWeight } from './recommend'
import { TMDB_GENRES, isAnime, mediaTypeOf, tmdbHasKey } from './media'
import { displayTitle } from './title'
import type { AnimeWithEntry, TmdbItem } from '@/types'

export interface PickSettings { on: boolean; perWeek: number; minRating: number; minVotes: number }
export const PICK_DEFAULTS: PickSettings = { on: false, perWeek: 3, minRating: 6.5, minVotes: 50 }
export const PICK_KEY = 'picks_settings', PICK_RAN = 'picks_ran', PICK_LOG = 'picks_log'
/** Below this a candidate is not picked, however few were found: a pick must match something you like. */
export const PICK_MIN = 1
const DAY = 86_400_000
const num = (v: unknown, min: number, max: number, d: number) => typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : d

/** Saved settings, checked (a hand-edited or old value never turns it on or lifts the caps past their limits). */
export function checkPickSettings(v: any): PickSettings {
  return { on: v?.on === true, perWeek: Math.round(num(v?.perWeek, 1, 10, PICK_DEFAULTS.perWeek)), minRating: num(v?.minRating, 0, 9, PICK_DEFAULTS.minRating), minVotes: Math.round(num(v?.minVotes, 0, 100_000, PICK_DEFAULTS.minVotes)) }
}
/** One line for Settings: how it chooses. */
export const pickRule = (s: PickSettings) =>
  `It looks at the movies and shows you rated highly or finished, asks TMDB what fans of those also like, keeps new or upcoming Tamil and English movies rated ${s.minRating}+ by at least ${s.minVotes} people, ranks them by your genres and languages, and asks Radarr for the best — at most ${s.perWeek} a week.`

/** The movies / shows you liked most, newest first among equals: what TMDB is asked about. */
export function seedsOf(library: AnimeWithEntry[], max = 5): AnimeWithEntry[] {
  const recent = (e: AnimeWithEntry) => e.entry?.finished_at ?? e.entry?.last_watched_at ?? ''
  return library.filter(e => !isAnime(e) && e.tmdb_id && tasteWeight(e) >= 1)
    .sort((a, b) => tasteWeight(b) - tasteWeight(a) || recent(b).localeCompare(recent(a))).slice(0, max)
}

/** Share of Tamil among the movies / shows you liked (0 … 1; 0 when none is known). */
export function tamilShare(library: AnimeWithEntry[]): number {
  const liked = library.filter(e => !isAnime(e) && tasteWeight(e) > 0 && e.original_language)
  return liked.length ? liked.filter(e => e.original_language === 'ta').length / liked.length : 0
}

export interface Candidate { item: TmdbItem; because: string[] }
/** One entry per movie, with every liked title that pointed to it. */
export function mergeCandidates(lists: { items: TmdbItem[]; because?: string }[]): Candidate[] {
  const by = new Map<number, Candidate>()
  for (const l of lists) for (const item of l.items) {
    if (mediaTypeOf(item) !== 'movie' || !item.tmdb_id) continue
    const c = by.get(item.tmdb_id) ?? { item, because: [] }
    if (l.because && !c.because.includes(l.because)) c.because.push(l.because)
    by.set(item.tmdb_id, c)
  }
  return [...by.values()]
}

const GENRE = new Map(TMDB_GENRES.movie)
// AniList's names for the same genres (anime in the library feed the taste profile too).
const ALIAS: Record<string, string> = { 'Science Fiction': 'Sci-Fi' }
const daysFrom = (today: string, d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY)

/** A candidate's score, or null when it is not eligible at all (language, date, rating, votes). */
export function scorePick(c: Candidate, o: { taste: Map<string, number>; share: number; settings: PickSettings; today: string }): number | null {
  const m = c.item, lang = m.original_language, rating = (m.mean_score ?? 0) / 10
  if (lang !== 'ta' && lang !== 'en') return null
  if (!m.release_date) return null
  const age = daysFrom(o.today, m.release_date)
  if (age < -120 || age > 180) return null // new (out within 120 days) or upcoming (within 180)
  if (rating < o.settings.minRating || (m.votes ?? 0) < o.settings.minVotes) return null
  const names = (m.genre_ids ?? []).map(g => GENRE.get(g)).filter((g): g is string => !!g)
  const affinity = names.length ? names.reduce((n, g) => n + (o.taste.get(`g:${g}`) ?? o.taste.get(`g:${ALIAS[g]}`) ?? 0), 0) / names.length : 0
  const language = lang === 'ta' ? 0.3 + o.share : 0.1 + 0.3 * (1 - o.share)
  return Math.min(c.because.length, 3) * 0.8 + affinity * 1.5 + language + (rating - o.settings.minRating) * 0.2
}

/** Eligible candidates that score PICK_MIN or more, best first, without the excluded TMDB ids. */
export function rankPicks(cands: Candidate[], o: Parameters<typeof scorePick>[1] & { exclude: Set<number> }): (Candidate & { score: number })[] {
  return cands.filter(c => !o.exclude.has(c.item.tmdb_id!))
    .map(c => ({ ...c, score: scorePick(c, o) ?? -Infinity })).filter(c => c.score >= PICK_MIN)
    .sort((a, b) => b.score - a.score || (b.item.votes ?? 0) - (a.item.votes ?? 0))
}

export interface PickLog { tmdbId: number; title: string; at: string }
export const checkLog = (v: unknown): PickLog[] => (Array.isArray(v) ? v.slice(0, 500) : []).filter((p: any) => Number.isInteger(p?.tmdbId) && typeof p.title === 'string' && !Number.isNaN(Date.parse(p.at)))
/** How many more may be picked now: `perWeek` minus the picks of the last seven days (a pick said "Not interested" to still counts). */
export const picksLeft = (log: PickLog[], perWeek: number, now: number) => Math.max(0, perWeek - log.filter(p => now - Date.parse(p.at) < 7 * DAY).length)

const localDay = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const state = async (key: string) => { try { return JSON.parse(await window.api.db.getAppState(key) ?? 'null') } catch { return null } }

export const loadPickSettings = async () => checkPickSettings(await state(PICK_KEY))
export const savePickSettings = (s: PickSettings) => window.api.db.setAppState(PICK_KEY, JSON.stringify(checkPickSettings(s)))

/**
 * One run, at most once a day while the app is open (TopNav asks at start and every three hours). Nothing at all — not
 * even a request to TMDB — unless switched on, Radarr has a folder and a quality, there is a TMDB key and the weekly
 * cap has room. Returns the titles asked for.
 */
export async function runPicks(library: AnimeWithEntry[], now = Date.now()): Promise<string[]> {
  const settings = await loadPickSettings()
  if (!settings.on) return []
  const last = Number(await window.api.db.getAppState(PICK_RAN))
  if (Number.isFinite(last) && last <= now && now - last < DAY) return []
  const radarr = (await window.api.server.config())?.radarr
  if (!radarr?.root || !radarr.profile || !await tmdbHasKey()) return []
  await window.api.db.setAppState(PICK_RAN, String(now))
  const log = checkLog(await state(PICK_LOG))
  const left = picksLeft(log, settings.perWeek, now)
  if (!left) return []

  const tracked = await window.api.server.tracked()
  // Every movie of the library is left out whatever its status — so a seen (Completed) one is never picked.
  const exclude = new Set<number>([...tracked.rejected, ...log.map(p => p.tmdbId), ...tracked.requests.filter(r => r.service === 'radarr').map(r => r.ref),
    ...library.filter(e => mediaTypeOf(e) === 'movie' && e.tmdb_id).map(e => e.tmdb_id!)])
  const ok = (r: Awaited<ReturnType<typeof window.api.tmdb.browse>>) => r.ok ? r.items : []
  const lists = await Promise.all([
    ...seedsOf(library).map(s => window.api.tmdb.related(mediaTypeOf(s) as 'movie' | 'tv', s.tmdb_id!).then(r => ({ items: ok(r), because: displayTitle(s) }), () => ({ items: [] }))),
    ...[() => window.api.tmdb.browse('new', 'movie'), () => window.api.tmdb.browse('upcoming', 'movie'), () => window.api.tmdb.tamil('new'), () => window.api.tmdb.tamil('upcoming')]
      .map(f => f().then(r => ({ items: ok(r) }), () => ({ items: [] }))),
  ])
  const ranked = rankPicks(mergeCandidates(lists), { taste: tasteProfile(library), share: tamilShare(library), settings, today: localDay(now), exclude })

  const picked: PickLog[] = []
  for (const c of ranked) {
    if (picked.length >= left) break
    const saved = await window.api.tmdb.ensure('movie', c.item.tmdb_id!)
    if (!saved.ok) continue
    const r = await window.api.server.request(saved.id, { via: 'pick' })
    if (r.ok) picked.push({ tmdbId: c.item.tmdb_id!, title: c.item.title, at: new Date(now).toISOString() })
    // The server not answering / not set up / its key refused: stop, tried again tomorrow. One title it does not
    // take (not found, rejected, already there): the next one.
    else if (r.reason === 'unreachable' || r.reason === 'not-set' || r.reason === 'bad-key') break
  }
  if (picked.length) await window.api.db.setAppState(PICK_LOG, JSON.stringify([...picked, ...log].slice(0, 500)))
  return picked.map(p => p.title)
}

let recs: Promise<TmdbItem[]> | null = null
/**
 * Home's movie / TV recommendations: TMDB's recommendations for the titles you liked most, those pointed to by more
 * of them first, without what is already in your lists. Asked once a session.
 */
export function tmdbRecommendations(library: AnimeWithEntry[]): Promise<TmdbItem[]> {
  return recs ??= (async () => {
    if (!await tmdbHasKey()) return []
    const mine = new Set(library.filter(e => e.tmdb_id).map(e => `${e.media_type}-${e.tmdb_id}`))
    const count = new Map<string, { item: TmdbItem; n: number }>()
    for (const s of seedsOf(library, 4)) {
      const r = await window.api.tmdb.related(mediaTypeOf(s) as 'movie' | 'tv', s.tmdb_id!).catch(() => null)
      for (const item of r?.ok ? r.items : []) {
        const k = `${item.media_type}-${item.tmdb_id}`
        if (!mine.has(k)) count.set(k, { item, n: (count.get(k)?.n ?? 0) + 1 })
      }
    }
    return [...count.values()].sort((a, b) => b.n - a.n || (b.item.mean_score ?? 0) - (a.item.mean_score ?? 0)).slice(0, 24).map(x => x.item)
  })()
}

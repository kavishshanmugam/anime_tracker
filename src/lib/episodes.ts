// Episode titles, thumbnails and air dates.
//   Primary: ani.zip (TVDB-backed, keyed by AniList id) — English titles, artwork, exact air time.
//   Fallback: AniList streamingEpisodes (official-stream titles/thumbnails) for anything missing.
//   Filler / recap flags: Jikan (MyAnimeList), fetched separately for long shows — see getEpisodeFlags.
import { getStreamingEpisodes } from './anilist'

export interface EpisodeMeta {
  number: number
  title: string | null
  thumbnail: string | null
  /** Air time (ms since epoch) if known. */
  airAt: number | null
  /** Short description of the episode, if known. */
  overview?: string | null
  /** From Jikan, when known (absent = not flagged, or not looked up). */
  filler?: boolean
  recap?: boolean
}

const memory = new Map<number, Promise<Map<number, EpisodeMeta>>>()
const TTL = 3 * 86_400_000

async function fromAniZip(anilistId: number): Promise<EpisodeMeta[]> {
  try {
    const res = await fetch(`https://api.ani.zip/mappings?anilist_id=${anilistId}`)
    if (!res.ok) return []
    const j = await res.json()
    const out: EpisodeMeta[] = []
    for (const [key, e] of Object.entries<any>(j.episodes ?? {})) {
      if (!/^\d+$/.test(key)) continue // skip specials ("S1"…)
      const n = Number(key)
      const air = e.airDateUtc ? Date.parse(e.airDateUtc) : e.airDate ? Date.parse(`${e.airDate}T12:00:00Z`) : NaN
      out.push({
        number: n,
        title: e.title?.en || e.title?.['x-jat'] || null,
        thumbnail: typeof e.image === 'string' && e.image ? e.image : null,
        airAt: Number.isFinite(air) ? air : null,
        overview: typeof (e.overview ?? e.summary) === 'string' ? (e.overview ?? e.summary) : null,
      })
    }
    return out
  } catch { return [] }
}

async function fromAniList(anilistId: number): Promise<EpisodeMeta[]> {
  const raw = await getStreamingEpisodes(anilistId).catch(() => [])
  const out: EpisodeMeta[] = []
  for (const e of raw) {
    // Titles look like "Episode 12 - The Title".
    const m = e.title?.match(/Episode\s+(\d+)(?:\s*[-–:]\s*(.+))?/i)
    if (!m) continue
    const number = Number(m[1])
    if (out.some(x => x.number === number)) continue
    out.push({ number, title: m[2]?.trim() || null, thumbnail: e.thumbnail || null, airAt: null })
  }
  return out
}

async function load(anilistId: number): Promise<Map<number, EpisodeMeta>> {
  const key = `episodes3_${anilistId}`
  try {
    const cached = await window.api?.db.getAppState(key)
    if (cached) {
      const { at, list } = JSON.parse(cached) as { at: number; list: EpisodeMeta[] }
      if (Date.now() - at < TTL) return new Map(list.map(e => [e.number, e]))
    }
  } catch { /* ignore */ }

  const [zip, al] = await Promise.all([fromAniZip(anilistId), fromAniList(anilistId)])
  const merged = new Map<number, EpisodeMeta>()
  for (const e of zip) merged.set(e.number, e)
  for (const e of al) {
    const cur = merged.get(e.number)
    if (!cur) merged.set(e.number, e)
    else merged.set(e.number, { ...cur, title: cur.title ?? e.title, thumbnail: cur.thumbnail ?? e.thumbnail })
  }
  const list = [...merged.values()].sort((a, b) => a.number - b.number)
  if (list.length) window.api?.db.setAppState(key, JSON.stringify({ at: Date.now(), list })).catch(() => {})
  return merged
}

export function getEpisodeMeta(anilistId: number | null | undefined): Promise<Map<number, EpisodeMeta>> {
  if (!anilistId) return Promise.resolve(new Map())
  let p = memory.get(anilistId)
  if (!p) { p = load(anilistId); memory.set(anilistId, p) }
  return p
}

/**
 * How many episodes have aired: from ani.zip air dates when present, otherwise from the
 * synced airing schedule / airing status (see upnext.latestAired).
 */
export function airedFromMeta(meta: Map<number, EpisodeMeta>, now = Date.now()): number | null {
  const dated = [...meta.values()].filter(e => e.airAt != null)
  if (!dated.length) return null
  const aired = dated.filter(e => e.airAt! <= now).map(e => e.number)
  return aired.length ? Math.max(...aired) : 0
}

/**
 * How many episodes of a title are out (0 = none, or not known). One rule for the title page and the home-server
 * player. `metaAired`: airedFromMeta of its episode list · `scheduleAired`: upnext.latestAired.
 */
export function airedCount(anime: { airing_status?: string | null; episodes_total?: number | null; media_type?: string | null }, metaAired: number | null, scheduleAired: number): number {
  const total = anime.episodes_total ?? 0, tmdb = !!anime.media_type && anime.media_type !== 'anime'
  const aired = anime.airing_status === 'NOT_YET_RELEASED' ? 0
    // A TV show's own episode list has every air date; the schedule window can miss its one past row.
    : tmdb && anime.airing_status === 'RELEASING' ? metaAired ?? 0
    : anime.airing_status === 'RELEASING' ? Math.min(metaAired ?? Infinity, Number.isFinite(scheduleAired) ? scheduleAired : Infinity)
    : (total || metaAired || 0)
  return Number.isFinite(aired) ? aired : (metaAired ?? total)
}

/**
 * airedCount with "none are out" (0) kept apart from "not known" (null). A 0 is known when the title has not started,
 * when its episode list is dated and nothing has aired, or when a running anime's schedule says so; any other 0 only
 * means there was nothing to count from.
 */
export function airedKnown(anime: Parameters<typeof airedCount>[0], metaAired: number | null, scheduleAired: number): number | null {
  const n = airedCount(anime, metaAired, scheduleAired), tmdb = !!anime.media_type && anime.media_type !== 'anime'
  return n > 0 || metaAired === 0 || anime.airing_status === 'NOT_YET_RELEASED' || (!tmdb && anime.airing_status === 'RELEASING') ? n : null
}

/** Whether the episode after `ep` can be offered: inside the title and already out (`aired` null = not known: only the total counts; 0 = none is). */
export const nextIsOut = (ep: number, aired: number | null, total: number | null | undefined) => (!total || ep < total) && (aired == null || ep < aired)

// ---------- Filler / recap flags (Jikan) ----------

/** Episode numbers flagged on MyAnimeList. */
export interface EpisodeFlags { filler: number[]; recap: number[] }

/** ponytail: short shows rarely have filler — only ask Jikan above this many episodes (or when the total is unknown). */
const FLAGS_MIN_EPISODES = 26
/** ponytail: 100 episodes a page, so this covers 1500 episodes; later ones just stay unflagged. Raise if a show outgrows it. */
const FLAGS_MAX_PAGES = 15
/** Jikan allows ~3 requests a second and 60 a minute. */
const FLAGS_PAGE_DELAY = 400

/** One page of Jikan's /anime/{id}/episodes → the flagged episode numbers on it, and whether more pages follow. */
export function jikanFlags(json: unknown): EpisodeFlags & { hasNext: boolean } {
  const j = json as { data?: unknown; pagination?: { has_next_page?: unknown } } | null
  const rows: any[] = Array.isArray(j?.data) ? j!.data as any[] : []
  const numbers = (key: 'filler' | 'recap') => rows.filter(r => r?.[key] === true && Number.isInteger(r?.mal_id) && r.mal_id > 0).map(r => r.mal_id as number)
  return { filler: numbers('filler'), recap: numbers('recap'), hasNext: j?.pagination?.has_next_page === true }
}

/** Copy of the episode map with the flags set (episodes we have no other details for still get an entry). */
export function withFlags(meta: Map<number, EpisodeMeta>, flags: EpisodeFlags): Map<number, EpisodeMeta> {
  const out = new Map(meta)
  const mark = (n: number, key: 'filler' | 'recap') => out.set(n, { ...(out.get(n) ?? { number: n, title: null, thumbnail: null, airAt: null }), [key]: true })
  for (const n of flags.filler) mark(n, 'filler')
  for (const n of flags.recap) mark(n, 'recap')
  return out
}

export const wantsFlags = (malId: number | null | undefined, episodesTotal: number | null | undefined): boolean =>
  !!malId && (episodesTotal == null || episodesTotal > FLAGS_MIN_EPISODES)

/** ponytail: a show Jikan can't answer for (unknown id, server error) isn't asked about again for an hour. */
const FLAGS_FAILED_TTL = 3_600_000
/** Is a failed answer worth remembering? Not "slow down" (429) — that says nothing about the show; try again next time. */
export const rememberFlagsFailure = (httpStatus: number): boolean => httpStatus !== 429

/** Flags, or null when Jikan has no answer for now (remembered for a while). Throws when it's worth asking again soon. */
async function loadFlags(malId: number): Promise<EpisodeFlags | null> {
  const key = `episode_flags1_${malId}`
  try {
    const cached = await window.api?.db.getAppState(key)
    if (cached) {
      const { at, flags } = JSON.parse(cached) as { at: number; flags: EpisodeFlags | null }
      if (Date.now() - at < (flags ? TTL : FLAGS_FAILED_TTL)) return flags
    }
  } catch { /* ignore */ }

  const remember = (flags: EpisodeFlags | null) => { window.api?.db.setAppState(key, JSON.stringify({ at: Date.now(), flags })).catch(() => {}); return flags }
  const flags: EpisodeFlags = { filler: [], recap: [] }
  for (let page = 1; page <= FLAGS_MAX_PAGES; page++) {
    if (page > 1) await new Promise(r => setTimeout(r, FLAGS_PAGE_DELAY))
    const res = await fetch(`https://api.jikan.moe/v4/anime/${malId}/episodes?page=${page}`) // offline: throws → asked again
    if (!res.ok) {
      if (rememberFlagsFailure(res.status)) return remember(null)
      throw new Error('Jikan is rate-limiting')
    }
    const part = jikanFlags(await res.json())
    flags.filler.push(...part.filler)
    flags.recap.push(...part.recap)
    if (!part.hasNext) break
  }
  return remember(flags)
}

const flagsMemory = new Map<number, Promise<EpisodeFlags | null>>()

/**
 * Filler / recap episode numbers for a long show, or null when not looked up / not known. Never rejects.
 * Slow the first time (one request per 100 episodes), so it is separate from getEpisodeMeta: show the list, then tag it.
 */
export function getEpisodeFlags(malId: number | null | undefined, episodesTotal: number | null | undefined): Promise<EpisodeFlags | null> {
  if (!malId || !wantsFlags(malId, episodesTotal)) return Promise.resolve(null)
  let p = flagsMemory.get(malId)
  if (!p) {
    p = loadFlags(malId).catch(() => { flagsMemory.delete(malId); return null }) // rate-limited / offline: ask again next time
    flagsMemory.set(malId, p)
  }
  return p
}

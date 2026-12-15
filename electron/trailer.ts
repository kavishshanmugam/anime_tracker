// Trailer previews on poster cards: which of a title's TMDB videos (two requests: /movie|tv/{id}, then its /videos) to
// play, and the facts the pop-out card shows (runtime / seasons, genres); for anime, the same from AniList's Media
// (its own trailer). Pure: covered by scripts/test-preview.ts.

export interface PreviewFacts {
  /** "2024" */
  year: string | null
  /** "★ 81%" (TMDB's users' rating) */
  rating: string | null
  /** "2h 15m" for a movie, "3 seasons" for a show; null when TMDB does not say. */
  length: string | null
  genres: string[]
  /** YouTube video key of the trailer to play, or null (backdrop only). */
  trailer: string | null
}

/**
 * The trailer to play: YouTube only; an official Trailer first, then an official Teaser, then unofficial ones of each;
 * within those English, then the title's original language, then any; newest first among equals.
 */
export function pickTrailer(videos: unknown, original: string | null | undefined): string | null {
  const list = Array.isArray(videos) ? videos : []
  const ok = list.filter((v: any) => v && v.site === 'YouTube' && typeof v.key === 'string' && /^[\w-]{6,20}$/.test(v.key) && (v.type === 'Trailer' || v.type === 'Teaser'))
  const rank = (v: any) => (v.official === false ? 2 : 0) + (v.type === 'Trailer' ? 0 : 1)
  const lang = (v: any) => v.iso_639_1 === 'en' ? 0 : original && v.iso_639_1 === original ? 1 : 2
  ok.sort((a: any, b: any) => rank(a) - rank(b) || lang(a) - lang(b) || String(b.published_at ?? '').localeCompare(String(a.published_at ?? '')))
  return ok[0]?.key ?? null
}

/** The video languages to ask TMDB for: English, untagged and the title's own language. */
export const videoLanguages = (original: unknown) => [...new Set(['en', 'null', ...(typeof original === 'string' && /^[a-z]{2}$/.test(original) ? [original] : [])])].join(',')

/** A TMDB detail answer (its videos under `videos`) → what the pop-out card needs. */
export function previewFacts(raw: any, type: 'movie' | 'tv'): PreviewFacts {
  const mins = typeof raw?.runtime === 'number' && raw.runtime > 0 ? Math.round(raw.runtime) : null
  const seasons = typeof raw?.number_of_seasons === 'number' && raw.number_of_seasons > 0 ? raw.number_of_seasons : null
  const length = type === 'movie'
    ? (mins ? (mins >= 60 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${mins}m`) : null)
    : (seasons ? `${seasons} season${seasons === 1 ? '' : 's'}` : null)
  const genres = (Array.isArray(raw?.genres) ? raw.genres : []).map((g: any) => g?.name).filter((n: unknown): n is string => typeof n === 'string').slice(0, 3)
  const date = String(raw?.release_date || raw?.first_air_date || '')
  const vote = typeof raw?.vote_average === 'number' && raw.vote_average > 0 && (raw.vote_count ?? 1) > 0 ? `★ ${Math.round(raw.vote_average * 10)}%` : null
  return { year: /^\d{4}/.test(date) ? date.slice(0, 4) : null, rating: vote, length, genres, trailer: pickTrailer(raw?.videos?.results, raw?.original_language) }
}

/** An AniList Media (trailer { id site } seasonYear meanScore episodes genres) → the pop-out's facts; YouTube trailers only. */
export function animeFacts(m: any): PreviewFacts {
  const t = m?.trailer
  const n = typeof m?.episodes === 'number' && m.episodes > 0 ? m.episodes : null
  return {
    year: typeof m?.seasonYear === 'number' ? String(m.seasonYear) : null,
    rating: typeof m?.meanScore === 'number' && m.meanScore > 0 ? `★ ${m.meanScore}%` : null,
    length: n ? `${n} ep${n === 1 ? '' : 's'}` : null,
    genres: (Array.isArray(m?.genres) ? m.genres : []).filter((g: unknown): g is string => typeof g === 'string').slice(0, 3),
    trailer: t?.site === 'youtube' && typeof t.id === 'string' && /^[\w-]{6,20}$/.test(t.id) ? t.id : null,
  }
}

/** The muted, looping embed of a trailer (youtube-nocookie: no cookies until played; nothing is downloaded or kept). */
export const trailerEmbed = (key: string) =>
  `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&mute=1&controls=0&playsinline=1&loop=1&playlist=${encodeURIComponent(key)}&start=10&enablejsapi=1&modestbranding=1&rel=0`

/** Requests of the trailer iframe that get a Referer (YouTube refuses embeds without one; a file:// page sends none). */
export const isTrailerFrame = (d: { url: string; resourceType: string }) => {
  try { const u = new URL(d.url); return d.resourceType === 'subFrame' && u.protocol === 'https:' && u.hostname === 'www.youtube-nocookie.com' && u.pathname.startsWith('/embed/') } catch { return false }
}

import type { AniListMedia, Anime } from '@/types'
import { mapAniListToAnime } from './anilist'
import { hasLocal } from './server'

/**
 * Where "play" leads for an episode. `local` (the title is in the user's Jellyfin library; unknown counts as no):
 * the home-server player, for any type. Otherwise an anime goes to the streaming player as before, and a movie / TV
 * show to its own page — those are NEVER sent to the streaming player.
 */
export function watchPath(anime: Pick<Anime, 'id' | 'title' | 'title_en' | 'mal_id' | 'episodes_total' | 'media_type'>, ep: number, local = hasLocal(anime.id)): string {
  if (local) return `/play/${anime.id}/${ep}`
  if (anime.media_type && anime.media_type !== 'anime') return `/anime/${anime.id}`
  const params = new URLSearchParams({ title: anime.title })
  if (anime.title_en) params.set('titleEn', anime.title_en)
  if (anime.mal_id) params.set('malId', String(anime.mal_id))
  if (anime.episodes_total) params.set('total', String(anime.episodes_total))
  return `/watch/${anime.id}/${ep}?${params}`
}

/**
 * The home-server player could not get this episode. Lists only know that the SERIES is on the server, so a missing
 * episode file (or one that cannot be matched) is found out here: an anime then plays from the streaming sites as it
 * always did, a movie / TV show goes back to its page (never to the streaming player). null = stay and show the
 * problem (server not set up, no user, a format the player cannot take, the server not answering).
 * Only `absent` says the file is not on the server; `unmatched` shows the answer's own message (`said`: what could
 * not be matched and what to do about it).
 */
export function missingFileRoute(anime: Parameters<typeof watchPath>[0], ep: number, reason: string, said?: string): { to: string; message: string } | null {
  if (reason !== 'absent' && reason !== 'unmatched') return null
  const sites = !anime.media_type || anime.media_type === 'anime'
  const message = (reason === 'unmatched' && said) || (anime.media_type === 'movie' ? 'This movie is not on your home server' : 'This episode is not on your home server')
  return sites ? { to: watchPath(anime, ep, false), message: `${message} — playing from the sites` } : { to: `/anime/${anime.id}`, message }
}

/** Show page for an AniList id. The `al-` prefix keeps it apart from local row ids, which share the same small numbers. */
export const anilistPath = (anilistId: number) => `/anime/al-${anilistId}`

/** Show page for a TMDB movie / TV show that may not be saved yet. */
export const tmdbPath = (type: 'movie' | 'tv', tmdbId: number) => `/anime/tm-${type}-${tmdbId}`

/**
 * The `/anime/:id` route param: a plain number is a local row id (any media type), `al-<n>` is an AniList id,
 * `tm-movie-<n>` / `tm-tv-<n>` is a TMDB id; anything else is invalid.
 */
export function parseAnimeParam(raw: string | null | undefined): { localId: number } | { anilistId: number } | { tmdb: { type: 'movie' | 'tv'; id: number } } | null {
  const t = /^tm-(movie|tv)-([1-9]\d{0,9})$/.exec(raw ?? '')
  if (t) return { tmdb: { type: t[1] as 'movie' | 'tv', id: Number(t[2]) } }
  const m = /^(al-)?([1-9]\d{0,9})$/.exec(raw ?? '')
  if (!m) return null
  return m[1] ? { anilistId: Number(m[2]) } : { localId: Number(m[2]) }
}

/**
 * Where the show page looks for `/anime/:id`, in order. `al-<n>` is only ever an AniList id (saved row, then AniList itself).
 * A plain number is a local row first; with no such row it is treated as an AniList id, as links made before `al-` existed expect.
 * `tm-…` is only ever a TMDB id: one step, which finds the saved row or fetches and saves it (in the main process).
 */
export function animeLookupOrder(raw: string | null | undefined): { by: 'local' | 'anilist' | 'remote' | 'tmdb'; id: number; type?: 'movie' | 'tv' }[] {
  const ref = parseAnimeParam(raw)
  if (!ref) return []
  if ('tmdb' in ref) return [{ by: 'tmdb', id: ref.tmdb.id, type: ref.tmdb.type }]
  const id = 'localId' in ref ? ref.localId : ref.anilistId
  return [...('localId' in ref ? [{ by: 'local' as const, id }] : []), { by: 'anilist', id }, { by: 'remote', id }]
}

/** Make sure an AniList show exists locally (needed before playing or listing it); returns the local id. */
export async function ensureLocal(media: AniListMedia): Promise<number> {
  const existing = await window.api.db.getAnimeByAnilistId(media.id)
  if (existing) return existing.id
  return window.api.db.upsertAnime(mapAniListToAnime(media))
}

export const stripHtml = (s: string | null | undefined) => (s ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

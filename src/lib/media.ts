// Media types: anime (AniList), movies and TV shows (TMDB) share one table and one library.
import type { MediaType } from '@/types'

/** A row's type; anything without one (rows from before movies / TV, objects built from AniList data) is anime. */
export const mediaTypeOf = (a: { media_type?: string | null } | null | undefined): MediaType =>
  a?.media_type === 'tv' || a?.media_type === 'movie' ? a.media_type : 'anime'

/** Gate for everything AniList / MAL / streaming-source specific: sync, sequels, dubs, filler flags, recommendations, the player. */
export const isAnime = (a: { media_type?: string | null } | null | undefined): boolean => mediaTypeOf(a) === 'anime'

/**
 * The episode count that finishes a title, or null when watching the last listed episode must not complete it:
 * a movie / TV row that is still running only lists the episodes announced so far. (Anime keeps its own rules.)
 * Used by every "+1 / mark watched" path: Home's Up Next, My List, the title page.
 */
export const completionTotal = (a: { media_type?: string | null; airing_status?: string | null; episodes_total?: number | null }): number | null =>
  !isAnime(a) && a.airing_status === 'RELEASING' ? null : a.episodes_total ?? null

let hasKey: Promise<boolean> | null = null
/** Whether a TMDB key is set (asked once; Settings calls tmdbKeyChanged after saving or removing the key). */
export const tmdbHasKey = (): Promise<boolean> => hasKey ??= Promise.resolve(window.api?.tmdb.status()).then(s => !!s?.hasKey, () => false)
export const tmdbKeyChanged = () => { hasKey = null }

export const MEDIA_LABEL: Record<MediaType, string> = { anime: 'Anime', tv: 'TV', movie: 'Movie' }

/** The All / Anime / Movies / TV switch ('' = all). */
export type MediaFilter = '' | MediaType
export const MEDIA_TABS: [MediaFilter, string][] = [['', 'All'], ['anime', 'Anime'], ['movie', 'Movies'], ['tv', 'TV']]
export const parseMediaFilter = (v: string | null | undefined): MediaFilter => v === 'anime' || v === 'tv' || v === 'movie' ? v : ''

/** Why a movie / TV show has no Watch button: they only ever play from the user's own server. */
export const PLAYBACK_LATER = 'Movies and TV shows play from your own home server (Jellyfin) once the file is there'

/** "S02E05". */
export const seasonEpisode = (season: number, episode: number) => `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`

// Show-page extras (trailer, studio id) from AniList — things the main media query / local DB don't carry.
import { gqlRaw } from './anilist'

export interface TrailerLink { url: string; thumbnail: string; site: 'YouTube' | 'Dailymotion' }

/**
 * Safe external link for an AniList trailer. Only YouTube / Dailymotion, and both URLs are built here from an id that
 * matches a strict pattern — nothing from the API is used as a URL. (AniList ids can carry stray whitespace → trimmed.)
 */
export function trailerLink(trailer: { id?: unknown; site?: unknown } | null | undefined): TrailerLink | null {
  if (!trailer || typeof trailer.id !== 'string' || typeof trailer.site !== 'string') return null
  const id = trailer.id.trim()
  const site = trailer.site.trim().toLowerCase()
  if (site === 'youtube' && /^[A-Za-z0-9_-]{11}$/.test(id))
    return { site: 'YouTube', url: `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, thumbnail: `https://i.ytimg.com/vi/${encodeURIComponent(id)}/hqdefault.jpg` }
  if (site === 'dailymotion' && /^[A-Za-z0-9]{1,20}$/.test(id))
    return { site: 'Dailymotion', url: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`, thumbnail: `https://www.dailymotion.com/thumbnail/video/${encodeURIComponent(id)}` }
  return null
}

export interface ShowExtras { trailer: TrailerLink | null; studio: { id: number; name: string } | null }
const extrasCache = new Map<number, Promise<ShowExtras>>()

/** Trailer + main studio (with its id, for the studio page) for a show. Cached for the session. */
export function getShowExtras(anilistId: number): Promise<ShowExtras> {
  let p = extrasCache.get(anilistId)
  if (!p) {
    p = gqlRaw(`query ($id: Int) { Media(id: $id, type: ANIME) { trailer { id site } studios(isMain: true) { nodes { id name } } } }`, { id: anilistId })
      .then(d => ({ trailer: trailerLink(d.Media?.trailer), studio: d.Media?.studios?.nodes?.[0] ?? null }))
    p.catch(() => extrasCache.delete(anilistId)) // failed → try again next visit
    extrasCache.set(anilistId, p)
  }
  return p
}

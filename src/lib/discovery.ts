// Show-page extras (trailer, studio id) and the studio / staff pages — AniList data the main media query / local DB don't carry.
import { gqlRaw } from './anilist'

// ---------------- studio / staff pages ----------------

export interface CardMedia {
  id: number; idMal: number | null; type?: string | null; isAdult?: boolean | null; title: { romaji: string; english: string | null }
  coverImage: { large: string; extraLarge: string | null }; bannerImage?: string | null; description: string | null; meanScore: number | null
  genres: string[]; format: string | null; status: string | null; episodes: number | null; seasonYear: number | null
  popularity?: number | null; startDate?: { year: number | null; month: number | null; day: number | null } | null
}
export interface WorksItem { media: CardMedia; role?: string }
export interface WorksPage { name: string; image: string | null; about: string; items: WorksItem[]; hasNext: boolean }
export type WorksSort = 'POPULARITY_DESC' | 'START_DATE_DESC'

const CARD = `id idMal type isAdult title { romaji english } coverImage { large extraLarge } bannerImage description meanScore genres format status episodes seasonYear popularity startDate { year month day }`

// Same order AniList uses: most popular first / newest first with undated (unannounced) titles on top.
const sortKey = (m: CardMedia, sort: WorksSort) => sort === 'POPULARITY_DESC' ? m.popularity ?? 0
  : m.startDate?.year ? m.startDate.year * 10000 + (m.startDate.month ?? 0) * 100 + (m.startDate.day ?? 0) : Infinity

/**
 * Add a page of works to what's already listed: one entry per anime, roles for the same show joined (also across pages).
 * With `sort`, the result is re-ordered — needed for people, whose voice roles and staff credits arrive as two separately paged lists.
 */
export function mergeWorks(prev: WorksItem[], more: WorksItem[], sort?: WorksSort): WorksItem[] {
  const byId = new Map(prev.map(i => [i.media.id, { ...i }]))
  for (const it of more) {
    const hit = byId.get(it.media.id)
    if (!hit) byId.set(it.media.id, { ...it })
    else if (it.role) for (const role of it.role.split(' · ')) if (!hit.role?.split(' · ').includes(role)) hit.role = hit.role ? `${hit.role} · ${role}` : role
  }
  const out = [...byId.values()]
  if (sort) out.sort((a, b) => sortKey(b.media, sort) - sortKey(a.media, sort) || 0) // `|| 0`: Infinity - Infinity is NaN
  return out
}

/** One entry per anime (adult titles and non-anime dropped — these connections can't filter them server-side); roles for the same show are joined. */
export function worksItems(raw: { media: CardMedia | null | undefined; role?: string | null }[], sort?: WorksSort): WorksItem[] {
  const ok = raw.filter((r): r is { media: CardMedia; role?: string | null } => !!r.media && !r.media.isAdult && !(r.media.type && r.media.type !== 'ANIME'))
  return mergeWorks([], ok.map(({ media, role }) => ({ media, role: role || undefined })), sort)
}

export async function getStudioWorks(id: number, sort: WorksSort, page: number): Promise<WorksPage> {
  const d = await gqlRaw(`query ($id: Int, $sort: [MediaSort], $page: Int) {
    Studio(id: $id) { name media(sort: $sort, page: $page, perPage: 30) { pageInfo { hasNextPage } nodes { ${CARD} } } } }`, { id, sort: [sort], page })
  if (!d.Studio) throw new Error('Studio not found')
  return {
    name: d.Studio.name, image: null, about: 'Studio',
    items: worksItems((d.Studio.media?.nodes ?? []).map((media: CardMedia) => ({ media }))),
    hasNext: !!d.Studio.media?.pageInfo?.hasNextPage,
  }
}

/** A person's anime: voice roles ("as Character") first, then production credits. */
export async function getStaffWorks(id: number, sort: WorksSort, page: number): Promise<WorksPage> {
  const d = await gqlRaw(`query ($id: Int, $sort: [MediaSort], $page: Int) {
    Staff(id: $id) { name { full } image { large } primaryOccupations
      characterMedia(sort: $sort, page: $page, perPage: 30) { pageInfo { hasNextPage } edges { characters { name { full } } node { ${CARD} } } }
      staffMedia(sort: $sort, type: ANIME, page: $page, perPage: 30) { pageInfo { hasNextPage } edges { staffRole node { ${CARD} } } } } }`, { id, sort: [sort], page })
  const s = d.Staff
  if (!s) throw new Error('Person not found')
  const voiced = (s.characterMedia?.edges ?? []).map((e: any) => {
    const names = (e.characters ?? []).map((c: any) => c?.name?.full).filter(Boolean).join(', ')
    return { media: e.node, role: names ? `as ${names}` : null }
  })
  const credits = (s.staffMedia?.edges ?? []).map((e: any) => ({ media: e.node, role: e.staffRole }))
  return {
    name: s.name?.full ?? 'Unknown', image: s.image?.large ?? null, about: (s.primaryOccupations ?? []).join(' · '),
    items: worksItems([...voiced, ...credits], sort),
    hasNext: !!(s.characterMedia?.pageInfo?.hasNextPage || s.staffMedia?.pageInfo?.hasNextPage),
  }
}

// ---------------- show page ----------------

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

export interface Person { id: number; name: string }
export interface CharacterCredit { id: number; name: string; image: string | null; role: string; jp: Person | null; en: Person | null }
export interface StaffCredit { id: number; name: string; image: string | null; role: string }
export interface Credits { characters: CharacterCredit[]; staff: StaffCredit[] }
const creditsCache = new Map<number, Promise<Credits>>()

/** Top 25 characters (main first) with their Japanese / English voice actors, and the top 25 staff. Cached for the session. */
export function getCredits(anilistId: number): Promise<Credits> {
  let p = creditsCache.get(anilistId)
  if (!p) {
    const person = (v: any): Person | null => (v?.id ? { id: v.id, name: v.name?.full ?? 'Unknown' } : null)
    p = gqlRaw(`query ($id: Int) { Media(id: $id, type: ANIME) {
      characters(sort: [ROLE, RELEVANCE, ID], perPage: 25) { edges { role node { id name { full } image { medium } }
        jp: voiceActors(language: JAPANESE, sort: [RELEVANCE, ID]) { id name { full } }
        en: voiceActors(language: ENGLISH, sort: [RELEVANCE, ID]) { id name { full } } } }
      staff(sort: [RELEVANCE, ID], perPage: 25) { edges { role node { id name { full } image { medium } } } } } }`, { id: anilistId })
      .then(d => ({
        characters: (d.Media?.characters?.edges ?? []).filter((e: any) => e?.node).map((e: any) => ({
          id: e.node.id, name: e.node.name?.full ?? 'Unknown', image: e.node.image?.medium ?? null, role: e.role ?? '', jp: person(e.jp?.[0]), en: person(e.en?.[0]),
        })),
        staff: (d.Media?.staff?.edges ?? []).filter((e: any) => e?.node).map((e: any) => ({
          id: e.node.id, name: e.node.name?.full ?? 'Unknown', image: e.node.image?.medium ?? null, role: e.role ?? '',
        })),
      }))
    p.catch(() => creditsCache.delete(anilistId))
    creditsCache.set(anilistId, p)
  }
  return p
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

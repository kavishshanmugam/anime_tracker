// Franchise tiles (Home, Movies) and their collection pages (/collection/:slug): which TMDB lists make up each one.
// Every id below was checked against TMDB (2026-12-15). Names are written in the app's own type: no official logos.
import type { TmdbItem } from '@/types'

/**
 * Where a franchise's titles come from (electron/tmdb.ts `collection`, which merges and de-duplicates them):
 * company = movies and shows of these production companies (TMDB /discover, either company; paged), collection = a
 * TMDB movie collection, keyword = movies and shows tagged with it (paged), cast = this actor's roles, ids = these titles
 * ("movie:11", "tv:82856").
 */
export type CollectionSource =
  | { kind: 'company'; ids: number[] }
  | { kind: 'collection'; ids: number[] }
  | { kind: 'keyword'; ids: number[] }
  | { kind: 'cast'; ids: number[] }
  | { kind: 'ids'; ids: string[] }

export interface Franchise {
  slug: string
  name: string
  blurb: string
  /** The title whose backdrop is the tile's and the banner's picture. */
  art: string
  sources: CollectionSource[]
  /** Story (in-universe) order, where it is known; titles not listed follow in release order. */
  story?: string[]
}

const MCU = ['movie:1771', 'movie:299537', 'movie:1726', 'movie:10138', 'movie:1724', 'movie:10195', 'movie:24428', 'movie:76338', 'movie:68721',
  'movie:100402', 'movie:118340', 'movie:283995', 'movie:99861', 'movie:102899', 'movie:271110', 'movie:497698', 'movie:284054', 'movie:315635',
  'movie:284052', 'movie:284053', 'movie:363088', 'movie:299536', 'movie:299534', 'tv:84958', 'tv:85271', 'tv:88396', 'movie:429617',
  'movie:566525', 'movie:524434', 'tv:88329', 'movie:634649', 'tv:92749', 'movie:453395', 'tv:92782', 'movie:616037', 'tv:92783',
  'movie:505642', 'movie:640146', 'movie:447365', 'tv:114472', 'movie:609681', 'tv:122226', 'tv:138501', 'movie:533535', 'movie:822119',
  'tv:202555', 'movie:986056', 'tv:114471', 'movie:617126']
const STAR_WARS = ['tv:114479', 'movie:1893', 'movie:1894', 'movie:12180', 'tv:4194', 'movie:1895', 'tv:105971', 'movie:348350', 'tv:92830',
  'tv:83867', 'tv:60554', 'movie:330459', 'movie:11', 'movie:1891', 'movie:1892', 'tv:82856', 'tv:115036', 'tv:114461', 'tv:202879',
  'movie:1228710', 'tv:79093', 'movie:140607', 'movie:181808', 'movie:181812', 'tv:114478']
const WIZARDING = ['movie:259316', 'movie:338952', 'movie:338953', 'movie:671', 'movie:672', 'movie:673', 'movie:674', 'movie:675', 'movie:767',
  'movie:12444', 'movie:12445', 'tv:224377']
const LCU = ['movie:587030', 'movie:743563', 'movie:949229'] // Kaithi, Vikram, Leo

export const FRANCHISES: Franchise[] = [
  { slug: 'marvel', name: 'Marvel', blurb: 'The Marvel Studios films and series', art: 'movie:299534',
    // Marvel Studios' TMDB list has every MCU title (checked); MCU only gives the story order.
    sources: [{ kind: 'company', ids: [420] }], story: MCU },
  { slug: 'star-wars', name: 'Star Wars', blurb: 'A galaxy far, far away: the saga, the stories and the series', art: 'movie:11',
    sources: [{ kind: 'collection', ids: [10] }, { kind: 'ids', ids: STAR_WARS }], story: STAR_WARS },
  { slug: 'pixar', name: 'Pixar', blurb: "Pixar's films, shorts and series", art: 'movie:862', sources: [{ kind: 'company', ids: [3] }] },
  { slug: 'disney', name: 'Disney', blurb: 'Walt Disney Pictures, animated and live action', art: 'movie:8587', sources: [{ kind: 'company', ids: [2] }] },
  { slug: 'dc', name: 'DC', blurb: 'Batman, Superman and the rest of DC', art: 'movie:414906', sources: [{ kind: 'company', ids: [128064, 9993, 429, 184898] }] },
  { slug: 'wizarding-world', name: 'Wizarding World', blurb: 'Harry Potter and Fantastic Beasts', art: 'movie:12445',
    sources: [{ kind: 'collection', ids: [1241, 435259] }, { kind: 'ids', ids: ['tv:224377'] }], story: WIZARDING },
  { slug: 'james-bond', name: 'James Bond', blurb: 'The 007 films', art: 'movie:37724', sources: [{ kind: 'collection', ids: [645] }] },
  { slug: 'fast-and-furious', name: 'Fast & Furious', blurb: 'Family, cars and physics-optional stunts', art: 'movie:168259', sources: [{ kind: 'collection', ids: [9485] }] },
  { slug: 'ghibli', name: 'Studio Ghibli', blurb: 'The hand-drawn worlds of Studio Ghibli', art: 'movie:129', sources: [{ kind: 'company', ids: [10342] }] },
  { slug: 'rajinikanth', name: 'Rajinikanth', blurb: 'Superstar: his roles in film and TV', art: 'movie:937020', sources: [{ kind: 'cast', ids: [91555] }] },
  { slug: 'vijay', name: 'Vijay', blurb: 'Thalapathy: his roles in film and TV', art: 'movie:949229', sources: [{ kind: 'cast', ids: [91547] }] },
  { slug: 'lcu', name: 'Lokesh Cinematic Universe', blurb: "Lokesh Kanagaraj's connected films", art: 'movie:743563',
    sources: [{ kind: 'ids', ids: LCU }, { kind: 'keyword', ids: [352123] }], story: LCU },
]

export const franchiseOf = (slug: string | undefined): Franchise | undefined => FRANCHISES.find(f => f.slug === slug)

/** "Starring …" asks about these: the 20 most recently finished movies / shows of the library (TMDB ids). */
export function finishedTitles(entries: { media_type?: string | null; tmdb_id?: number | null; entry?: { my_status?: string; updated_at?: string } | null }[]): { type: 'movie' | 'tv'; id: number }[] {
  return entries.filter(e => e.tmdb_id && (e.media_type === 'movie' || e.media_type === 'tv') && e.entry?.my_status === 'completed')
    .sort((a, b) => (b.entry?.updated_at ?? '').localeCompare(a.entry?.updated_at ?? '')).slice(0, 20)
    .map(e => ({ type: e.media_type as 'movie' | 'tv', id: e.tmdb_id! }))
}

export type CollectionSort = 'release' | 'story' | 'newest'
export type CollectionFilter = '' | 'movie' | 'tv'
export const keyOfItem = (m: Pick<TmdbItem, 'media_type' | 'tmdb_id'>) => `${m.media_type}:${m.tmdb_id}`
/** A loaded page added to what a collection page has: each title once (the copy already there stays). */
export function mergeItems(have: TmdbItem[], page: TmdbItem[]): TmdbItem[] {
  const seen = new Set(have.map(keyOfItem))
  return [...have, ...page.filter(m => !seen.has(keyOfItem(m)) && seen.add(keyOfItem(m)))]
}

/**
 * A collection page's list: only movies or shows (filter), in release order (oldest first, undated last), newest first
 * (undated = not announced yet, first), or story order (`story`; the rest after it, in release order).
 */
export function sortCollection(items: TmdbItem[], sort: CollectionSort, filter: CollectionFilter = '', story: string[] = []): TmdbItem[] {
  const date = (m: TmdbItem) => m.release_date ?? ''
  const release = (a: TmdbItem, b: TmdbItem) => (!date(a) ? 1 : 0) - (!date(b) ? 1 : 0) || date(a).localeCompare(date(b))
  const pos = new Map(story.map((k, i) => [k, i]))
  const at = (m: TmdbItem) => pos.get(keyOfItem(m)) ?? Infinity
  const cmp = sort === 'newest' ? (a: TmdbItem, b: TmdbItem) => (!date(b) ? 1 : 0) - (!date(a) ? 1 : 0) || date(b).localeCompare(date(a))
    : sort === 'story' && story.length ? (a: TmdbItem, b: TmdbItem) => (at(a) === at(b) ? 0 : at(a) < at(b) ? -1 : 1) || release(a, b)
    : release
  return items.filter(m => !filter || m.media_type === filter).sort(cmp)
}

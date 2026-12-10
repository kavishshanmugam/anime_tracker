// Two-way sync, the pure part: turn what AniList / MyAnimeList returned into validated entries, and decide per show
// what to write here, what to send to the site and what to add. No Electron / database imports — see scripts/test-sync.ts.

export type Service = 'anilist' | 'mal'
export type MyStatus = 'watching' | 'completed' | 'plan_to_watch' | 'on_hold' | 'dropped'

/** The fields both sides share, in Home Media's terms. score 0 = not scored, rewatch 0 = never rewatched, null date = not set. */
export interface SyncFields {
  status: MyStatus
  progress: number
  score: number
  started_at: string | null
  finished_at: string | null
  rewatch: number
}
export interface RemoteEntry extends SyncFields {
  anilistId: number | null
  malId: number | null
  title: string
  /** When the site last changed the entry, in ms since epoch (null = the site did not say). */
  updatedAt: number | null
}
/** A library row joined with its show (database.ts getSyncEntries). */
export interface LocalEntry {
  anime_id: number
  title: string
  anilist_id: number | null
  mal_id: number | null
  my_status: string
  progress: number | null
  my_score: number | null
  started_at: string | null
  finished_at: string | null
  rewatch_count: number | null
  updated_at: string | null
}
export interface FieldChange { field: keyof SyncFields; from: string; to: string }
export interface MergePlan {
  /**
   * patch = library_entry columns to write. stamp = the row's new `updated_at`: the site's own "last changed" time when the
   * row then equals the site (so a pull does not make old values look freshly edited to the other service), null = now.
   */
  toApplyLocally: { anime_id: number; title: string; patch: Record<string, string | number | null>; changes: FieldChange[]; stamp: string | null }[]
  toPush: { anime_id: number; title: string; changes: FieldChange[] }[]
  /** On the site, not in the library. */
  newLocal: RemoteEntry[]
  /**
   * Matched shows whose other-service id the site knows and Home Media does not yet (AniList entries carry the MAL id):
   * record it, so pushes reach that service and its own pull matches the show instead of offering a duplicate.
   */
  toLink: ({ anime_id: number; title: string } & IdFill)[]
  /** Shows where the site had more progress / Completed although the copy here was changed later (the site's values are kept). */
  siteAhead: number
  unchanged: number
  notes: string[]
}

// ---- status / date mapping (both directions) ----
const STATUSES: MyStatus[] = ['watching', 'completed', 'plan_to_watch', 'on_hold', 'dropped']
export const AL_STATUS: Record<string, string> = { watching: 'CURRENT', completed: 'COMPLETED', plan_to_watch: 'PLANNING', on_hold: 'PAUSED', dropped: 'DROPPED' }
export const MAL_STATUS: Record<string, string> = { watching: 'watching', completed: 'completed', plan_to_watch: 'plan_to_watch', on_hold: 'on_hold', dropped: 'dropped' }
const FROM_AL: Record<string, MyStatus> = { CURRENT: 'watching', REPEATING: 'watching', COMPLETED: 'completed', PLANNING: 'plan_to_watch', PAUSED: 'on_hold', DROPPED: 'dropped' }
/** Home Media has no "rewatching" status: it is Watching with a rewatch count. */
export const isRewatching = (e: { my_status: string; rewatch_count?: number | null }) => (e.rewatch_count ?? 0) > 0 && e.my_status === 'watching'
export const toAniListStatus = (e: { my_status: string; rewatch_count?: number | null }) => isRewatching(e) ? 'REPEATING' : AL_STATUS[e.my_status] ?? 'PLANNING'
/** 'YYYY-MM-DD' → AniList FuzzyDateInput. */
export const fuzzy = (d?: string | null) => { if (!d) return null; const [y, m, dd] = d.split('-').map(Number); return { year: y || null, month: m || null, day: dd || null } }

// ---- validation of everything a site sends ----
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const MAX_ID = 2 ** 31 - 1
// ponytail: fixed sanity caps (10 000 episodes, 1000 rewatches, 300-character titles); raise if a real list hits them.
const MAX_EP = 10_000, MAX_REWATCH = 1000, MAX_TITLE = 300

/** A real calendar day as 'YYYY-MM-DD', or null. */
function day(y: unknown, m: unknown, d: unknown): string | null {
  if (!int(y, 1900, 2100) || !int(m, 1, 12) || !int(d, 1, 31)) return null
  const t = new Date(Date.UTC(y, m - 1, d))
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null // 31 February and friends
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
/** 'YYYY-MM-DD…' → 'YYYY-MM-DD'; undefined when it is not a real day. Start / finish dates are plain calendar days: no time zone involved. */
function dayString(s: unknown): string | undefined {
  const m = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s) : null
  return (m && day(+m[1], +m[2], +m[3])) ?? undefined
}
const title = (...c: unknown[]) => { const t = c.find(x => typeof x === 'string' && x.trim()); return typeof t === 'string' ? t.trim().slice(0, MAX_TITLE) : '' }

/** Library `updated_at` → ms. SQLite's datetime('now') is UTC written without a zone ('2026-12-04 09:30:00'); ISO with a zone is taken as written. */
export function parseLocalTime(s: unknown): number | null {
  if (typeof s !== 'string') return null
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/.exec(s)
  if (m) { const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]); return day(+m[1], +m[2], +m[3]) && +m[4] < 24 && +m[5] < 60 && +m[6] < 60 ? t : null }
  return parseIsoTime(s)
}
/** ms → 'YYYY-MM-DD HH:MM:SS' in UTC, the format SQLite's datetime('now') writes (inverse of parseLocalTime). */
export const toLocalTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ')
/** ISO 8601 with an explicit zone (MAL: '2018-04-25T15:59:52+00:00') → ms; anything else → null. */
export function parseIsoTime(s: unknown): number | null {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(s)) return null
  const t = Date.parse(s)
  return Number.isNaN(t) ? null : t
}

/** One AniList MediaList entry → RemoteEntry, or null when anything about it is off (the whole entry is then ignored). */
export function fromAniList(raw: any): RemoteEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const status = typeof raw.status === 'string' ? FROM_AL[raw.status] : undefined
  const progress = raw.progress ?? 0, repeat = raw.repeat ?? 0, score = raw.score ?? 0, malId = raw.media?.idMal ?? null
  if (!status || !int(raw.mediaId, 1, MAX_ID) || !int(progress, 0, MAX_EP) || !int(repeat, 0, MAX_REWATCH)) return null
  if (typeof score !== 'number' || !(score >= 0 && score <= 10)) return null
  if (malId !== null && !int(malId, 1, MAX_ID)) return null
  // ponytail: a partial date (year only, year + month) counts as "not set"; Home Media stores whole days.
  const date = (f: any) => f == null ? null : typeof f !== 'object' ? undefined
    : f.year == null || f.month == null || f.day == null ? null : day(f.year, f.month, f.day) ?? undefined
  const started_at = date(raw.startedAt), finished_at = date(raw.completedAt)
  if (started_at === undefined || finished_at === undefined) return null
  if (raw.updatedAt != null && !int(raw.updatedAt, 0, 4_102_444_800)) return null // seconds, before 2100
  return {
    anilistId: raw.mediaId, malId, title: title(raw.media?.title?.english, raw.media?.title?.romaji) || `AniList #${raw.mediaId}`,
    // Score is asked for as POINT_10; an account on another scale gets it converted by AniList, rounded here to Home Media's whole 1-10.
    status, progress, score: Math.round(score), started_at, finished_at,
    rewatch: raw.status === 'REPEATING' ? Math.max(repeat, 1) : repeat,
    updatedAt: raw.updatedAt ? raw.updatedAt * 1000 : null,
  }
}

/** One MAL animelist row ({ node, list_status }) → RemoteEntry, or null when anything about it is off. */
export function fromMal(raw: any): RemoteEntry | null {
  const ls = raw?.list_status
  if (!ls || typeof ls !== 'object' || !int(raw.node?.id, 1, MAX_ID)) return null
  const status = STATUSES.find(s => s === ls.status)
  const progress = ls.num_episodes_watched ?? 0, score = ls.score ?? 0, times = ls.num_times_rewatched ?? 0, rewatching = ls.is_rewatching ?? false
  if (!status || !int(progress, 0, MAX_EP) || !int(score, 0, 10) || !int(times, 0, MAX_REWATCH) || typeof rewatching !== 'boolean') return null
  // ponytail: MAL also allows '2017-10' / '2017'; like AniList's partial dates those count as "not set".
  const date = (s: unknown) => s == null || (typeof s === 'string' && /^\d{4}(-\d{2})?$/.test(s)) ? null : dayString(s)
  const started_at = date(ls.start_date), finished_at = date(ls.finish_date)
  if (started_at === undefined || finished_at === undefined) return null
  const updatedAt = ls.updated_at == null ? null : parseIsoTime(ls.updated_at)
  if (ls.updated_at != null && updatedAt === null) return null
  // Rewatching: the reference says MAL "treats the anime as 'watching'" then, but not which status the API returns (its
  // website keeps such entries under Completed). Either shape is read as Home Media's rewatching: Watching + a rewatch count.
  return {
    anilistId: null, malId: raw.node.id, title: title(raw.node.title) || `MAL #${raw.node.id}`,
    status: rewatching ? 'watching' : status, progress, score, started_at, finished_at,
    rewatch: rewatching ? Math.max(times, 1) : times, updatedAt,
  }
}

export function normalise(service: Service, raws: unknown): { entries: RemoteEntry[]; rejected: number } {
  const entries: RemoteEntry[] = []
  let rejected = 0
  for (const raw of Array.isArray(raws) ? raws : []) {
    const e = service === 'anilist' ? fromAniList(raw) : fromMal(raw)
    if (e) entries.push(e); else rejected++
  }
  return { entries, rejected }
}

// ---- linking service ids ----
export type IdFill = { anilist_id?: number; mal_id?: number }
/**
 * Which of `ids` may be written onto an anime row: only where the row has none (an existing id is never replaced),
 * and only when no other row already has that id (ownerOf → that row's id, if any).
 */
export function idsToFill(
  row: { id: number; anilist_id: number | null; mal_id: number | null },
  ids: { anilist_id?: number | null; mal_id?: number | null },
  ownerOf: (col: 'anilist_id' | 'mal_id', id: number) => number | null | undefined,
): IdFill {
  const out: IdFill = {}
  for (const col of ['anilist_id', 'mal_id'] as const) {
    const id = ids[col]
    if (int(id, 1, MAX_ID) && !row[col] && (ownerOf(col, id) ?? row.id) === row.id) out[col] = id
  }
  return out
}

/**
 * Where a show that is only on the site goes, given the anime rows (if any) that already have its MAL id / its AniList id:
 * both ids on two different rows → reject (attaching the entry to either could be the wrong show); one row → reuse it;
 * none → create a bare row.
 */
export function placeAddition(byMal: number | null | undefined, byAniList: number | null | undefined): { action: 'create' } | { action: 'reuse'; id: number } | { action: 'reject' } {
  if (byMal && byAniList && byMal !== byAniList) return { action: 'reject' }
  const id = byMal || byAniList
  return id ? { action: 'reuse', id } : { action: 'create' }
}

// ---- merge ----
/** Clocks closer together than this cannot say which side is newer. */
export const SKEW_MS = 5 * 60_000
const FIELDS = ['status', 'progress', 'score', 'started_at', 'finished_at', 'rewatch'] as const
const COLUMN: Record<keyof SyncFields, string> = { status: 'my_status', progress: 'progress', score: 'my_score', started_at: 'started_at', finished_at: 'finished_at', rewatch: 'rewatch_count' }
const STATUS_LABEL: Record<MyStatus, string> = { watching: 'Watching', completed: 'Completed', plan_to_watch: 'Plan to watch', on_hold: 'On hold', dropped: 'Dropped' }
const show = (f: keyof SyncFields, v: string | number | null) => f === 'status' ? STATUS_LABEL[v as MyStatus] : v === null || (f === 'score' && v === 0) ? '—' : String(v)
const diff = (from: SyncFields, to: SyncFields): FieldChange[] =>
  FIELDS.filter(f => from[f] !== to[f]).map(f => ({ field: f, from: show(f, from[f]), to: show(f, to[f]) }))

function localFields(l: LocalEntry): SyncFields {
  const n = (v: unknown, max: number) => int(v, 0, max) ? v : 0
  return {
    status: STATUSES.find(s => s === l.my_status) ?? 'plan_to_watch', progress: n(l.progress, MAX_EP), score: n(l.my_score, 10),
    started_at: dayString(l.started_at) ?? null, finished_at: dayString(l.finished_at) ?? null, rewatch: n(l.rewatch_count, MAX_REWATCH),
  }
}

/**
 * Compare the library with one site's list. Per show, the side changed most recently wins, except that:
 * - an empty value (no score, no date, 0 rewatches) never erases a filled one, whichever side is newer;
 * - when both changed within SKEW_MS of each other, the side with the higher progress wins (noted);
 * - a show missing on the site is left alone here, and one missing here is proposed as an addition;
 * - a show whose "last changed" time is unusable on either side is left alone (noted).
 */
export function mergePlan(service: Service, locals: LocalEntry[], remotes: RemoteEntry[]): MergePlan {
  const plan: MergePlan = { toApplyLocally: [], toPush: [], newLocal: [], toLink: [], siteAhead: 0, unchanged: 0, notes: [] }
  const site = service === 'anilist' ? 'AniList' : 'MyAnimeList'
  const [lkey, rkey] = service === 'anilist' ? ['anilist_id', 'anilistId'] as const : ['mal_id', 'malId'] as const

  // A show in several custom lists arrives once per list: keep the most recently changed copy.
  const byId = new Map<number, RemoteEntry>()
  for (const r of remotes) {
    const id = r[rkey]
    if (!id) continue
    const prev = byId.get(id)
    if (!prev || (r.updatedAt ?? 0) > (prev.updatedAt ?? 0)) byId.set(id, r)
  }

  const localById = new Map<number, LocalEntry>(), localByMal = new Map<number, LocalEntry>()
  for (const l of locals) {
    const id = l[lkey]
    if (id && !localById.has(id)) localById.set(id, l)
    if (service === 'anilist' && l.mal_id && !localByMal.has(l.mal_id)) localByMal.set(l.mal_id, l)
  }

  const matched = new Set<number>()
  const newByMal = new Map<number, RemoteEntry>()
  let undecided = 0
  for (const [id, r] of byId) {
    let l = localById.get(id)
    // A show imported from MAL that has no AniList id yet is still the same show: AniList tells us its MAL id.
    // (MAL does not know AniList ids, so there is no such fallback the other way round.)
    const viaMal = !l && r.malId && service === 'anilist' ? localByMal.get(r.malId) : undefined
    if (viaMal?.anilist_id) { // same MAL id, but already tied to another AniList entry: not ours to decide
      plan.notes.push(`${viaMal.title}: AniList lists "${r.title}" (#${id}) under the same MyAnimeList id, but this show is already linked to AniList #${viaMal.anilist_id} — left alone`)
      continue
    }
    l ??= viaMal
    if (!l) {
      // Two AniList entries with one MAL id cannot both become shows here (the MAL id belongs to one row): add the first, say so for the rest.
      const twin = service === 'anilist' && r.malId ? newByMal.get(r.malId) : undefined
      if (twin) { plan.notes.push(`${r.title}: AniList gives it the same MyAnimeList id (#${r.malId}) as "${twin.title}" — only "${twin.title}" is added`); continue }
      if (service === 'anilist' && r.malId) newByMal.set(r.malId, r)
      plan.newLocal.push(r)
      continue
    }
    if (matched.has(l.anime_id)) continue // two site entries for one show here: the first one counts
    matched.add(l.anime_id)
    if (l === viaMal) plan.toLink.push({ anime_id: l.anime_id, title: l.title, anilist_id: id })
    else if (service === 'anilist' && r.malId && !l.mal_id) {
      const owner = localByMal.get(r.malId)
      if (owner) plan.notes.push(`${l.title}: AniList says its MyAnimeList id is #${r.malId}, but "${owner.title}" already has that id here — not linked`)
      else plan.toLink.push({ anime_id: l.anime_id, title: l.title, mal_id: r.malId })
    }

    const L = localFields(l), R: SyncFields = r
    if (!diff(L, R).length) { plan.unchanged++; continue }
    const tl = parseLocalTime(l.updated_at), tr = r.updatedAt
    if (tl === null || tr === null) { undecided++; continue }

    let remoteWins = tr > tl
    if (Math.abs(tr - tl) <= SKEW_MS && L.progress !== R.progress) {
      remoteWins = R.progress > L.progress
      plan.notes.push(`${l.title}: changed here and on ${site} within minutes of each other — kept the higher progress (${Math.max(L.progress, R.progress)})`)
    }
    const [W, O] = remoteWins ? [R, L] : [L, R]
    const M: SyncFields = {
      status: W.status, progress: W.progress, score: W.score || O.score,
      started_at: W.started_at ?? O.started_at, finished_at: W.finished_at ?? O.finished_at, rewatch: W.rewatch || O.rewatch,
    }
    // The site is never sent lower progress, and never moved away from Completed, just because the copy here was touched
    // later (a freshly imported old list is "newer" than everything): the site's higher progress / Completed is taken here.
    // ponytail: no exceptions — rolling progress back (or un-completing) on purpose in Home Media will not reach the site through
    // a pull; change it on the site. Upgrade path: a per-field "changed by the user at" time instead of one row timestamp.
    if (!remoteWins && (R.progress > L.progress || (R.status === 'completed' && L.status !== 'completed'))) {
      M.progress = Math.max(L.progress, R.progress)
      if (R.status === 'completed') M.status = 'completed'
      plan.siteAhead++
    }
    if (M.progress < L.progress) plan.notes.push(`${l.title}: progress goes down here (${L.progress} → ${M.progress}) because the ${site} change is newer`)

    const here = diff(L, M), there = diff(R, M)
    if (here.length) plan.toApplyLocally.push({
      anime_id: l.anime_id, title: l.title, changes: here, patch: Object.fromEntries(here.map(c => [COLUMN[c.field], M[c.field]])),
      stamp: there.length ? null : toLocalTime(tr),
    })
    if (there.length) plan.toPush.push({ anime_id: l.anime_id, title: l.title, changes: there })
  }

  if (plan.siteAhead) plan.notes.push(`${plan.siteAhead} show${plan.siteAhead === 1 ? '' : 's'}: ${site} was ahead (more episodes, or Completed) although the copy in Home Media was changed later — ${site}'s progress / Completed is kept. To go back on purpose, change it on ${site}.`)

  if (undecided) plan.notes.push(`${undecided} show${undecided === 1 ? ' differs' : 's differ'} but ${undecided === 1 ? 'has' : 'have'} no usable "last changed" time — left alone on both sides`)
  const onlyHere = locals.length - matched.size
  if (onlyHere > 0) plan.notes.push(`${onlyHere} show${onlyHere === 1 ? ' is' : 's are'} in Home Media but not on ${site} — left as ${onlyHere === 1 ? 'it is' : 'they are'} ("Sync whole library now" sends them)`)
  return plan
}

export interface PlanChange { title: string; where: 'here' | 'site' | 'new'; field: string; from: string; to: string }
export interface PlanSummary { updates: number; additions: number; pushes: number; links: number; siteAhead: number; unchanged: number; changes: PlanChange[]; more: number; notes: string[] }
const FIELD_LABEL: Record<keyof SyncFields, string> = { status: 'Status', progress: 'Progress', score: 'Score', started_at: 'Started', finished_at: 'Finished', rewatch: 'Rewatches' }

/** Counts plus a capped, readable list of changes for the preview. */
export function summarise(plan: MergePlan, cap = 200): PlanSummary {
  const all: PlanChange[] = [
    ...plan.toApplyLocally.flatMap(u => u.changes.map(c => ({ title: u.title, where: 'here' as const, field: FIELD_LABEL[c.field], from: c.from, to: c.to }))),
    ...plan.newLocal.map(r => ({ title: r.title, where: 'new' as const, field: 'New', from: '—', to: `${STATUS_LABEL[r.status]} · ep ${r.progress}${r.score ? ` · score ${r.score}` : ''}` })),
    ...plan.toPush.flatMap(u => u.changes.map(c => ({ title: u.title, where: 'site' as const, field: FIELD_LABEL[c.field], from: c.from, to: c.to }))),
  ]
  return {
    updates: plan.toApplyLocally.length, additions: plan.newLocal.length, pushes: plan.toPush.length, links: plan.toLink.length, siteAhead: plan.siteAhead, unchanged: plan.unchanged,
    changes: all.slice(0, cap), more: Math.max(0, all.length - cap), notes: plan.notes.slice(0, 50),
  }
}

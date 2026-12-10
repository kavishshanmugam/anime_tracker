// Pure stats maths: watch streaks and the year in review ("Wrapped").
// Days are 'YYYY-MM-DD' strings in the user's LOCAL time zone everywhere here (the database converts
// watch_event.watched_at, which is stored in UTC, with SQLite's 'localtime'), so this file does no time-zone work.

/** Local calendar day of a Date, as 'YYYY-MM-DD'. */
export const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

/** 'YYYY-MM-DD' → that local day at midnight. (`new Date('YYYY-MM-DD')` would be UTC midnight: the day before, west of Greenwich.) */
export const parseDay = (day: string) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d) }

/** Calendar day → day number (days since 1970), or NaN for anything that is not a real 'YYYY-MM-DD'. */
function dayNumber(day: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return NaN
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3])
  return new Date(t).getUTCDate() === +m[3] ? t / 86_400_000 : NaN // rejects 2026-02-31, 0000-00-00
}

/**
 * Streaks of consecutive days with at least one watched episode.
 * `current` ends today — or yesterday, when nothing has been watched yet today (the streak is still alive).
 */
export function streaks(days: Iterable<string>, today: string): { current: number; longest: number } {
  const nums = [...new Set([...days].map(dayNumber).filter(n => !Number.isNaN(n)))].sort((a, b) => a - b)
  const now = dayNumber(today)
  let longest = 0, run = 0, current = 0
  for (let i = 0; i < nums.length; i++) {
    run = i > 0 && nums[i] === nums[i - 1] + 1 ? run + 1 : 1
    if (run > longest) longest = run
    if (nums[i] === now || nums[i] === now - 1) current = run
  }
  return { current, longest }
}

// ---- Year in review ----

export interface WrappedEvent { anime_id: number; episode: number; day: string }
export interface WrappedShow {
  id: number; title: string; title_en: string | null; cover_url: string | null
  genres: string | null; studio: string | null; duration: number | null
  my_score: number | null; my_status: string | null; started_at: string | null; finished_at: string | null
}
/** What `db:getWrapped` returns: that year's watch events (oldest first) and every show they or the year's start / finish dates touch. */
export interface WrappedRows { years: number[]; events: WrappedEvent[]; shows: WrappedShow[] }

export interface Wrapped {
  year: number
  /** Episodes logged in Home Media this year, and their running time. Imported lists have no per-episode log. */
  episodes: number
  hours: number
  /** Shows with a finish date in the year (includes imported entries). */
  completed: WrappedShow[]
  /** How many of `completed` have no episode logged this year (imported, or marked complete in one go). */
  completedWithoutLog: number
  /** Counted once per show watched or finished this year. */
  topGenres: { name: string; count: number }[]
  topStudios: { name: string; count: number }[]
  topScored: WrappedShow[]
  busiestMonth: { month: number; count: number } | null
  busiestDay: { day: string; count: number } | null
  longestStreak: number
  first: { show: WrappedShow; day: string } | null
  last: { show: WrappedShow; day: string } | null
  mostBinged: { show: WrappedShow; day: string; count: number } | null
}

export function parseGenres(raw: string | null): string[] {
  if (!raw) return []
  try { const g = JSON.parse(raw); if (Array.isArray(g)) return g.filter(x => typeof x === 'string' && x) } catch { /* comma list */ }
  return raw.split(',').map(g => g.trim()).filter(Boolean)
}

const top = (counts: Map<string, number>, n: number) =>
  [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, n)
const bump = <K>(m: Map<K, number>, k: K) => m.set(k, (m.get(k) ?? 0) + 1).get(k)!
/** Highest count; the earliest key wins a tie (Map keeps insertion order). */
const maxEntry = <K>(m: Map<K, number>) => { let best: [K, number] | null = null; for (const e of m) if (!best || e[1] > best[1]) best = e; return best }

export function wrapped(rows: WrappedRows, year: number): Wrapped {
  const inYear = (d: string | null | undefined): d is string => !!d && d.startsWith(`${year}-`) && !Number.isNaN(dayNumber(d))
  const shows = new Map(rows.shows.map(s => [s.id, s]))
  const events = rows.events.filter(e => inYear(e.day) && shows.has(e.anime_id)).sort((a, b) => a.day.localeCompare(b.day))

  const perDay = new Map<string, number>(), perMonth = new Map<number, number>(), perShowDay = new Map<string, number>()
  const logged = new Set<number>()
  let minutes = 0
  for (const e of events) {
    bump(perDay, e.day); bump(perMonth, Number(e.day.slice(5, 7)) - 1); bump(perShowDay, `${e.anime_id}|${e.day}`)
    logged.add(e.anime_id)
    minutes += shows.get(e.anime_id)!.duration ?? 24 // same default episode length as the Stats page
  }

  const completed = rows.shows.filter(s => s.my_status === 'completed' && inYear(s.finished_at))
    .sort((a, b) => a.finished_at!.localeCompare(b.finished_at!))
  const touched = rows.shows.filter(s => logged.has(s.id) || completed.includes(s))
  const genres = new Map<string, number>(), studios = new Map<string, number>()
  for (const s of touched) {
    for (const g of parseGenres(s.genres)) bump(genres, g)
    if (s.studio) bump(studios, s.studio)
  }

  // First / last show: episode log plus start and finish dates, so imported entries count too.
  const marks = [
    ...events.map(e => ({ day: e.day, id: e.anime_id })),
    ...rows.shows.flatMap(s => [s.started_at, s.finished_at].filter(inYear).map(day => ({ day, id: s.id }))),
  ].sort((a, b) => a.day.localeCompare(b.day)) // stable: the log comes first within a day
  const mark = (m: { day: string; id: number } | undefined) => m ? { show: shows.get(m.id)!, day: m.day } : null

  const month = maxEntry(perMonth), day = maxEntry(perDay), binge = maxEntry(perShowDay)
  return {
    year,
    episodes: events.length,
    hours: Math.round(minutes / 6) / 10,
    completed,
    completedWithoutLog: completed.filter(s => !logged.has(s.id)).length,
    topGenres: top(genres, 5),
    topStudios: top(studios, 5),
    topScored: touched.filter(s => (s.my_score ?? 0) > 0).sort((a, b) => b.my_score! - a.my_score! || a.title.localeCompare(b.title)).slice(0, 5),
    busiestMonth: month && { month: month[0], count: month[1] },
    busiestDay: day && { day: day[0], count: day[1] },
    longestStreak: streaks(perDay.keys(), `${year}-12-31`).longest,
    first: mark(marks[0]),
    last: mark(marks[marks.length - 1]),
    mostBinged: binge && binge[1] > 1
      ? { show: shows.get(Number(binge[0].split('|')[0]))!, day: binge[0].split('|')[1], count: binge[1] } : null,
  }
}

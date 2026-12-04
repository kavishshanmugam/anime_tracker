import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import EmptyState from '@/components/EmptyState'
import { SkeletonText } from '@/components/Skeleton'
import { displayTitle } from '@/lib/title'
import { wrapped, type WrappedRows, type WrappedShow } from '@/lib/stats'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
// 'YYYY-MM-DD' is a local calendar day; build the Date from its parts so it isn't shifted by the time zone.
const fmtDay = (day: string) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'long' })
}

function Card({ label, value, sub }: { label: string; value: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="rounded-card border border-border bg-bg-1 p-4">
      <p className="text-xs text-text-3">{label}</p>
      <p className="mt-1 truncate font-mono text-2xl font-bold text-text-1">{value}</p>
      {sub && <p className="mt-1 truncate text-xs text-text-2">{sub}</p>}
    </div>
  )
}

function ShowLink({ show }: { show: WrappedShow }) {
  return <Link to={`/anime/${show.id}`} className="text-text-1 hover:text-accent">{displayTitle(show)}</Link>
}

function Ranked({ title, items }: { title: string; items: { name: string; count: number }[] }) {
  if (!items.length) return null
  return (
    <section>
      <h2 className="mb-3 font-display text-base font-semibold text-text-1">{title}</h2>
      <ol className="space-y-1.5">
        {items.map((g, i) => (
          <li key={g.name} className="flex items-center gap-3 text-sm">
            <span className="w-4 font-mono text-xs text-text-3">{i + 1}</span>
            <span className="flex-1 truncate text-text-1">{g.name}</span>
            <span className="font-mono text-xs text-text-3">{g.count} show{g.count !== 1 ? 's' : ''}</span>
          </li>
        ))}
      </ol>
    </section>
  )
}

export default function Wrapped() {
  const navigate = useNavigate()
  const params = useParams()
  const thisYear = new Date().getFullYear()
  const year = /^(19[7-9]\d|20\d\d)$/.test(params.year ?? '') ? Number(params.year) : thisYear
  const [rows, setRows] = useState<WrappedRows | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!window.api) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    window.api.db.getWrapped(year)
      .then(r => { if (!cancelled) setRows(r) })
      .catch(() => { if (!cancelled) setRows(null) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [year])

  const w = useMemo(() => rows && wrapped(rows, year), [rows, year])
  const years = [...new Set([year, ...(rows?.years ?? [])])].sort((a, b) => b - a)

  const header = (
    <div className="flex flex-wrap items-center gap-3">
      <h1 className="font-display text-3xl font-black text-text-1">{year} in review</h1>
      <div className="flex-1" />
      <div className="flex flex-wrap gap-1">
        {years.map(y => (
          <button key={y} onClick={() => navigate(`/wrapped/${y}`, { replace: true })}
            className={`rounded-card border px-3 py-1 font-mono text-xs transition-colors ${
              y === year ? 'border-accent bg-accent/10 text-text-1' : 'border-border text-text-3 hover:bg-bg-1 hover:text-text-1'}`}>{y}</button>
        ))}
      </div>
    </div>
  )

  if (loading) return <div className="space-y-6 p-6">{Array.from({ length: 3 }, (_, i) => <SkeletonText key={i} height="120px" />)}</div>

  if (!w || (w.episodes === 0 && w.completed.length === 0 && !w.first)) {
    return (
      <div className="space-y-8 p-6">
        {header}
        <EmptyState title={`Nothing recorded for ${year}`} description="Watch or finish something and it will show up here."
          action={{ label: 'Back to Stats', onClick: () => navigate('/stats') }} />
      </div>
    )
  }

  return (
    <div className="space-y-8 p-6">
      {header}

      <p className="text-xs text-text-3">
        Episodes, hours, busiest month and day, streak and binge only count episodes you watched or marked in Senpai.
        Lists imported from MyAnimeList or AniList have no per-episode history, so they only add start and finish dates
        {w.completedWithoutLog > 0 && <> — {w.completedWithoutLog} of the {w.completed.length} shows completed in {year} have no episode log</>}.
      </p>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Card label="Episodes logged in Senpai" value={w.episodes.toLocaleString()} />
        <Card label="Hours (logged episodes)" value={w.hours.toLocaleString()} />
        <Card label="Shows completed" value={w.completed.length} />
        <Card label="Longest streak" value={`${w.longestStreak} day${w.longestStreak !== 1 ? 's' : ''}`} />
        {w.busiestMonth && <Card label="Busiest month" value={MONTHS[w.busiestMonth.month]} sub={`${w.busiestMonth.count} episodes`} />}
        {w.busiestDay && <Card label="Busiest day" value={fmtDay(w.busiestDay.day)} sub={`${w.busiestDay.count} episodes`} />}
        {w.mostBinged && <Card label="Most binged" value={`${w.mostBinged.count} eps in a day`}
          sub={<><ShowLink show={w.mostBinged.show} /> · {fmtDay(w.mostBinged.day)}</>} />}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        {w.first && <Card label="First show of the year" value={<ShowLink show={w.first.show} />} sub={fmtDay(w.first.day)} />}
        {w.last && <Card label="Latest show of the year" value={<ShowLink show={w.last.show} />} sub={fmtDay(w.last.day)} />}
      </div>

      <div className="grid gap-8 md:grid-cols-2">
        <Ranked title="Top Genres" items={w.topGenres} />
        <Ranked title="Top Studios" items={w.topStudios} />
      </div>

      {w.topScored.length > 0 && (
        <section>
          <h2 className="mb-3 font-display text-base font-semibold text-text-1">Your Highest Scored</h2>
          <div className="flex gap-3 overflow-x-auto pb-1">
            {w.topScored.map(show => (
              <Link key={show.id} to={`/anime/${show.id}`} className="group w-28 shrink-0">
                <div className="aspect-[2/3] overflow-hidden rounded-card bg-bg-2">
                  {show.cover_url
                    ? <img src={show.cover_url} alt={displayTitle(show)} loading="lazy" className="h-full w-full object-cover transition-transform group-hover:scale-105" />
                    : <div className="flex h-full items-center justify-center p-2 text-xs text-text-3">{displayTitle(show)}</div>}
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-text-1">{displayTitle(show)}</p>
                <p className="font-mono text-xs text-text-3">{show.my_score} / 10</p>
              </Link>
            ))}
          </div>
        </section>
      )}

      {w.completed.length > 0 && (
        <section>
          <h2 className="mb-3 font-display text-base font-semibold text-text-1">Completed in {year}</h2>
          <ul className="grid gap-x-6 gap-y-1 text-sm md:grid-cols-2">
            {w.completed.map(show => (
              <li key={show.id} className="flex gap-3">
                <span className="w-24 shrink-0 font-mono text-xs leading-5 text-text-3">{fmtDay(show.finished_at!)}</span>
                <span className="truncate"><ShowLink show={show} /></span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

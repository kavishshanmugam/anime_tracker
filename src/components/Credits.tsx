import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { SkeletonText } from '@/components/Skeleton'
import { getCredits, type Credits as CreditsData, type Person } from '@/lib/discovery'

const titleCase = (s: string) => (s ? s.charAt(0) + s.slice(1).toLowerCase() : '')

function Face({ src }: { src: string | null }) {
  return (
    <div className="h-16 w-12 shrink-0 overflow-hidden rounded-[4px] bg-bg-2">
      {src && <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />}
    </div>
  )
}

const personLink = (p: Person | null, label: string) => p && (
  <p className="truncate text-xs text-text-3">
    <span className="mr-1 font-mono text-[10px] uppercase">{label}</span>
    <Link to={`/staff/${p.id}`} className="text-text-2 hover:text-accent hover:underline">{p.name}</Link>
  </p>
)

/** "Characters & Staff" tab of the show page. Mounted (and so fetched) only when the tab is opened. */
export default function Credits({ anilistId }: { anilistId: number }) {
  const [data, setData] = useState<CreditsData | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    setData(null)
    setFailed(false)
    getCredits(anilistId).then(c => { if (live) setData(c) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [anilistId, attempt])

  if (failed) return (
    <div className="space-y-3 py-6">
      <p className="text-sm text-text-3">Couldn't load characters and staff from AniList.</p>
      <button onClick={() => setAttempt(a => a + 1)} className="rounded-[4px] border border-border px-5 py-2 text-sm font-bold uppercase text-text-2 hover:bg-bg-1">Try again</button>
    </div>
  )
  if (!data) return <div className="space-y-3 py-2"><SkeletonText width="30%" /><SkeletonText height="4rem" /><SkeletonText height="4rem" /></div>
  if (!data.characters.length && !data.staff.length) return <p className="py-6 text-sm text-text-3">AniList has no characters or staff listed for this show yet.</p>

  const grid = 'grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3'
  const cardCls = 'flex items-center gap-3 rounded-card border border-border bg-bg-1 p-2'
  return (
    <>
      {data.characters.length > 0 && (
        <section>
          <h2 className="mb-3 font-display text-lg font-bold text-text-1">Characters</h2>
          <div className={grid}>
            {data.characters.map((c, i) => (
              <div key={`${c.id}-${i}`} className={cardCls}>
                <Face src={c.image} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-text-1">{c.name}</p>
                  <p className="text-[11px] uppercase tracking-wide text-text-3">{titleCase(c.role)}</p>
                  {personLink(c.jp, 'JP')}
                  {personLink(c.en, 'EN')}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {data.staff.length > 0 && (
        <section>
          <h2 className="mb-3 font-display text-lg font-bold text-text-1">Staff</h2>
          <div className={grid}>
            {data.staff.map((s, i) => (
              <div key={`${s.id}-${i}`} className={cardCls}>
                <Face src={s.image} />
                <div className="min-w-0 flex-1">
                  <Link to={`/staff/${s.id}`} className="block truncate text-sm font-semibold text-text-1 hover:text-accent hover:underline">{s.name}</Link>
                  <p className="text-xs text-text-3">{s.role}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  )
}

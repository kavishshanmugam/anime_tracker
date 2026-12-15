import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Shelf from '@/components/Shelf'
import PosterCard from '@/components/PosterCard'
import EmptyState from '@/components/EmptyState'
import { useLibrary } from '@/hooks/useLibrary'
import { useMyList } from '@/hooks/useMyList'
import { useToast } from '@/hooks/useToast'
import { inMyList, listRow, sendToServer, type ListRow } from '@/lib/mylist'
import { onServerChanged, serverConfig, serverLabel, serverStatuses } from '@/lib/server'
import { MEDIA_LABEL, mediaTypeOf } from '@/lib/media'
import { displayTitle } from '@/lib/title'
import type { ServerStatus } from '@/types'

const ROWS: { key: ListRow; title: string; subtitle?: string }[] = [
  { key: 'continue', title: 'Continue watching' },
  { key: 'ready', title: 'Ready to watch', subtitle: 'On your home server' },
  { key: 'downloading', title: 'Downloading', subtitle: 'Asked for — on its way to your server' },
  { key: 'soon', title: 'Coming soon', subtitle: 'Not out yet: downloads by itself on release' },
  { key: 'absent', title: 'Not on the server yet' },
]

/**
 * My List: movies, TV and anime that are Watching or Plan to Watch (see src/lib/mylist.ts), in rows by where they are
 * on the home server. Titles that were in the library before 0.9 are never sent by themselves: they show here as
 * "Not on the server yet" with a Get it button.
 */
export default function MyList() {
  const navigate = useNavigate()
  const { entries, loading } = useLibrary()
  const myList = useMyList()
  const { toast } = useToast()
  const mine = useMemo(() => entries.filter(e => inMyList(e.entry)).sort((a, b) => (b.entry?.updated_at ?? '').localeCompare(a.entry?.updated_at ?? '')), [entries])
  const [statuses, setStatuses] = useState<Record<number, ServerStatus>>({})
  const [server, setServer] = useState<boolean | null>(null)
  const [asking, setAsking] = useState<Set<number>>(new Set())
  const ids = mine.map(e => e.id).join()
  const [tick, setTick] = useState(0)

  useEffect(() => { serverConfig().then(c => setServer(!!(c?.sonarr || c?.radarr))) }, [tick])
  useEffect(() => {
    let live = true
    serverStatuses(mine.map(e => e.id)).then(s => { if (live) setStatuses(s) })
    return () => { live = false }
  }, [ids, tick]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const again = () => setTick(t => t + 1)
    window.addEventListener('mylist:server', again)
    const off = onServerChanged(again), timer = setInterval(again, 60_000)
    return () => { window.removeEventListener('mylist:server', again); off(); clearInterval(timer) }
  }, [])

  const getIt = async (id: number) => {
    if (asking.has(id)) return
    setAsking(a => new Set(a).add(id))
    try { toast(await sendToServer(id)) } finally { setAsking(a => { const n = new Set(a); n.delete(id); return n }) }
  }

  if (!loading && !mine.length) return (
    <EmptyState title="My List is empty" description="Add movies, TV shows and anime with + My List on any title or card. With your home server set up, adding also downloads it." />
  )
  const grouped = (key: ListRow) => mine.filter(a => listRow(a, statuses[a.id]) === key)
  return (
    <div className="-mx-4 space-y-10 pb-16 lg:-mx-10">
      <div className="px-4 lg:px-10">
        <h1 className="font-display text-3xl font-black text-text-1">My List</h1>
        {server === false && (
          <p className="mt-1 text-sm text-text-3">Set up your home server in <Link to="/settings" className="text-accent hover:underline">Settings → Home server</Link> and adding to My List also downloads it.</p>
        )}
      </div>
      {ROWS.map(({ key, title, subtitle }) => {
        const items = grouped(key)
        if (!items.length) return null
        return (
          <Shelf key={key} title={title} subtitle={subtitle}>
            {items.map(a => {
              const s = statuses[a.id], total = a.episodes_total ?? 0, ep = a.entry?.progress ?? 0
              const state = serverLabel(s) || (server ? (s?.state === 'unmatched' ? 'Not found on the server' : 'Not on the server') : '')
              return (
                <div key={a.id} className="w-[170px] shrink-0 lg:w-[190px]">
                  <PosterCard
                    title={displayTitle(a)} cover={a.cover_url} synopsis={a.synopsis}
                    meta={[MEDIA_LABEL[mediaTypeOf(a)], a.season_year ? String(a.season_year) : '']}
                    subtitle={<>
                      <span className="block">{[MEDIA_LABEL[mediaTypeOf(a)], ep ? `E${ep}${total ? `/${total}` : ''}` : ''].filter(Boolean).join(' · ')}</span>
                      {state && <span className={`block ${s?.state === 'present' ? 'text-accent' : 'text-text-3'}`}>{state}</span>}
                    </>}
                    progress={total && ep ? Math.min(1, ep / total) : undefined}
                    onClick={() => navigate(`/anime/${a.id}`)}
                    {...myList.cardProps({ id: a.id })}
                  />
                  {server && !s && (
                    <button onClick={() => getIt(a.id)} disabled={asking.has(a.id)}
                      className="mt-1.5 w-full rounded-[4px] border border-accent/50 px-2 py-1 text-xs font-semibold text-accent hover:bg-accent/10 disabled:opacity-50">
                      {asking.has(a.id) ? 'Asking…' : 'Get it'}
                    </button>
                  )}
                </div>
              )
            })}
          </Shelf>
        )
      })}
    </div>
  )
}

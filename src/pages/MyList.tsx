import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { previewOf } from '@/components/CardPreview'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Shelf from '@/components/Shelf'
import PosterCard from '@/components/PosterCard'
import EmptyState from '@/components/EmptyState'
import { useLibrary } from '@/hooks/useLibrary'
import { useMyList } from '@/hooks/useMyList'
import { useToast } from '@/hooks/useToast'
import { inMyList, listRow, sendToServer, type ListRow } from '@/lib/mylist'
import { localSet, onServerChanged, serverConfig, serverLabel, serverStatuses, subscribeLocal } from '@/lib/server'
import { MEDIA_LABEL, MEDIA_TABS, mediaTypeOf, type MediaFilter } from '@/lib/media'
import { watchedList } from '@/lib/seen'
import { watchPath } from '@/lib/watch'
import { displayTitle } from '@/lib/title'
import type { ServerStatus } from '@/types'

const ROWS: { key: ListRow; title: string; subtitle?: string }[] = [
  { key: 'continue', title: 'Continue watching' },
  { key: 'ready', title: 'Ready to watch', subtitle: 'On your home server' },
  { key: 'downloading', title: 'Downloading', subtitle: 'Asked for — on its way to your server' },
  { key: 'soon', title: 'Coming soon', subtitle: 'Not out yet: downloads by itself on release' },
  { key: 'absent', title: 'Not on the server yet' },
  { key: 'unknown', title: 'On My List', subtitle: 'Your server is not answering right now' },
]

const tabClass = (on: boolean) => `rounded-full px-4 py-1.5 text-sm font-semibold transition-colors ${on ? 'bg-accent text-white' : 'bg-bg-1 text-text-2 ring-1 ring-border hover:text-text-1'}`

/** The page's two tabs: My List (what you watch next) and Watched (what you have seen). */
export default function MyListPage() {
  const [params, setParams] = useSearchParams()
  const watched = params.get('tab') === 'watched'
  return (
    <div className="-mx-4 space-y-6 pb-16 lg:-mx-10">
      <div className="flex flex-wrap items-end gap-4 px-4 lg:px-10">
        <h1 className="font-display text-3xl font-black text-text-1">My List</h1>
        <div className="flex gap-2 pb-0.5" role="group" aria-label="My List or Watched">
          <button className={tabClass(!watched)} aria-pressed={!watched} onClick={() => setParams({}, { replace: true })}>My List</button>
          <button className={tabClass(watched)} aria-pressed={watched} onClick={() => setParams({ tab: 'watched' }, { replace: true })}>Watched</button>
        </div>
      </div>
      {watched ? <Watched /> : <MyList />}
    </div>
  )
}

/**
 * Watched: every title you have seen (Completed) — movies, TV and anime — the last finished first. Rewatch puts it back
 * on My List from the start (and asks the home server for it again); Undo seen takes the mark off; Play when the file
 * is on your server.
 */
function Watched() {
  const navigate = useNavigate()
  const { entries, loading } = useLibrary()
  const myList = useMyList()
  const [filter, setFilter] = useState<MediaFilter>('')
  const local = useSyncExternalStore(subscribeLocal, localSet)
  const all = useMemo(() => watchedList(entries), [entries])
  const shown = useMemo(() => watchedList(entries, filter), [entries, filter])
  if (!loading && !all.length) return (
    <EmptyState title="Nothing watched yet" description="Mark a title ✓ Seen on its card or its page and it moves here — out of the suggestions — with Rewatch for later." />
  )
  const small = 'flex-1 rounded-[4px] border px-2 py-1 text-xs font-semibold disabled:opacity-50'
  return (
    <div className="space-y-5 px-4 lg:px-10">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
        {MEDIA_TABS.map(([v, label]) => (
          <button key={v} className={tabClass(filter === v)} aria-pressed={filter === v} onClick={() => setFilter(v)}>
            {label === 'All' ? 'All' : v === 'movie' ? 'Movies' : label} <span className="opacity-70">{v ? all.filter(a => mediaTypeOf(a) === v).length : all.length}</span>
          </button>
        ))}
        <span className="ml-auto text-sm text-text-3">{shown.length} seen</span>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
        {shown.map(a => (
          <div key={a.id}>
            <PosterCard title={displayTitle(a)} cover={a.cover_url} backdrop={a.banner_url} synopsis={a.synopsis} preview={previewOf(a)}
              meta={[MEDIA_LABEL[mediaTypeOf(a)], a.season_year ? String(a.season_year) : '']}
              subtitle={[MEDIA_LABEL[mediaTypeOf(a)], a.entry?.finished_at ? `Seen ${new Date(`${a.entry.finished_at}T12:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : 'Seen', a.entry?.rewatch_count ? `rewatched ${a.entry.rewatch_count}×` : ''].filter(Boolean).join(' · ')}
              onClick={() => navigate(`/anime/${a.id}`)}
              onPlay={local.has(a.id) ? () => navigate(watchPath(a, 1, true)) : undefined} />
            <div className="mt-1.5 flex gap-1.5">
              <button onClick={() => myList.rewatch(a.id)} disabled={myList.isBusy({ id: a.id })} title="Back on My List from the start — your home server gets it again if the file is gone"
                className={`${small} border-accent/50 text-accent hover:bg-accent/10`}>↻ Rewatch</button>
              <button onClick={() => myList.markSeen({ id: a.id })} disabled={myList.isBusy({ id: a.id })} title="Take the seen mark off: back to what it was before"
                className={`${small} border-border text-text-2 hover:text-text-1`}>Undo seen</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/**
 * My List: movies, TV and anime that are Watching or Plan to Watch (see src/lib/mylist.ts), in rows by where they are
 * on the home server. Titles that were in the library before 0.9 are never sent by themselves: they show here as
 * "Not on the server yet" with a Get it button.
 */
function MyList() {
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
    serverStatuses(mine).then(s => { if (live) setStatuses(s) })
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
    <div className="space-y-10">
      <div className="px-4 lg:px-10">
        {server === false && (
          <p className="text-sm text-text-3">Set up your home server in <Link to="/settings" className="text-accent hover:underline">Settings → Home server</Link> and adding to My List also downloads it.</p>
        )}
      </div>
      {ROWS.map(({ key, title, subtitle }) => {
        const items = grouped(key)
        if (!items.length) return null
        return (
          <Shelf key={key} title={title} subtitle={subtitle}>
            {items.map(a => {
              const s = statuses[a.id], total = a.episodes_total ?? 0, ep = a.entry?.progress ?? 0
              const state = serverLabel(s) || (server ? (s?.state === 'error' ? 'Server unavailable' : s?.state === 'unmatched' ? 'Not found on the server' : 'Not on the server') : '')
              return (
                <div key={a.id} className="w-[170px] shrink-0 lg:w-[190px]">
                  <PosterCard
                    title={displayTitle(a)} cover={a.cover_url} backdrop={a.banner_url} synopsis={a.synopsis} preview={previewOf(a)}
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
                      {asking.has(a.id) ? 'Asking…' : 'Get'}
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

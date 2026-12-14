import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { queueLabel, timeLeft } from '@/lib/server'
import type { ElectronAPI } from '@/types'

type Queue = Awaited<ReturnType<ElectronAPI['server']['queue']>>
const EVERY_MS = 15_000

/** What Sonarr and Radarr are downloading right now. Refreshes by itself while the window is visible. `embedded`: a section of the Server page. */
export default function Downloads({ embedded = false }: { embedded?: boolean }) {
  const [queue, setQueue] = useState<Queue | null>(null)
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState<number | null>(null)

  // `fresh` = the Refresh button: skips the main process's short memory and shows on the button. The timer's refreshes are silent.
  const load = useCallback(async (fresh = false) => {
    if (fresh) setBusy(true)
    try { setQueue(await window.api.server.queue(fresh)); setAt(Date.now()) } catch { setQueue(q => q ?? { configured: true, items: [], errors: [{ service: 'Home Media', message: 'Could not read the downloads' }] }) } finally { setBusy(false) }
  }, [])

  useEffect(() => {
    load()
    // Slow auto-refresh, paused while the window is hidden or minimised; one catch-up when it comes back.
    const timer = setInterval(() => { if (!document.hidden) load() }, EVERY_MS)
    const back = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', back)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back) }
  }, [load])

  return (
    <div className={embedded ? 'space-y-3' : 'mx-auto max-w-3xl space-y-5'}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1">
          {embedded ? <h2 className="font-display text-xl font-bold text-text-1">Downloading</h2> : <h1 className="font-display text-3xl font-black text-text-1">Downloads</h1>}
          <p className="text-sm text-text-3">What your home server is getting right now (Sonarr and Radarr).</p>
        </div>
        {at && <span className="text-xs text-text-3">Updated {new Date(at).toLocaleTimeString()}</span>}
        <button onClick={() => load(true)} disabled={busy} className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-1 disabled:opacity-50">{busy ? 'Refreshing…' : 'Refresh'}</button>
      </div>

      {!queue && <p className="text-sm text-text-3" role="status">Asking your home server…</p>}
      {queue && !queue.configured && !embedded && (
        <p className="text-sm text-text-3">No home server is set up yet. Connect Sonarr or Radarr in <Link to="/settings?tab=server" className="text-accent hover:underline">Settings → Home server</Link>.</p>
      )}
      {queue?.errors.map(e => <p key={e.service} className="text-sm text-status-dropped">{e.service}: {e.message}</p>)}
      {queue?.configured && !queue.items.length && !queue.errors.length && <p className="text-sm text-text-3">Nothing is downloading.</p>}

      {!!queue?.items.length && (
        <div className="space-y-2">
          {queue.items.map(q => (
            <div key={`${q.service}-${q.id}`} className="space-y-2 rounded-card border border-border bg-bg-1 p-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <p className="min-w-0 flex-1 truncate text-sm font-semibold text-text-1">{q.title}{q.detail && <span className="font-normal text-text-2"> · {q.detail}</span>}</p>
                <span className="text-xs text-text-3">{q.service === 'sonarr' ? 'Sonarr' : 'Radarr'}</span>
                <span className={`text-xs font-semibold ${q.warning ? 'text-status-onhold' : 'text-text-2'}`}>{queueLabel(q)}</span>
                <span className="w-24 text-right font-mono text-xs text-text-2">{q.percent}%{q.status === 'downloading' && timeLeft(q.timeleft) ? ` · ${timeLeft(q.timeleft)}` : ''}</span>
              </div>
              <div role="progressbar" aria-label={`${q.title}${q.detail ? ` ${q.detail}` : ''}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={q.percent} className="h-1.5 w-full overflow-hidden rounded-full bg-bg-2"><div className="h-full rounded-full bg-accent" style={{ width: `${q.percent}%` }} /></div>
              {q.message && <p className={`text-xs ${q.warning ? 'text-status-onhold' : 'text-text-3'}`}>{q.message}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

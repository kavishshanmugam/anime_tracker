import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Downloads from './Downloads'
import RemovePanel, { btn, quiet } from '@/components/RemovePanel'
import { AutoClean } from '@/components/HomeServerSettings'
import { liveLine } from '@/components/ServerBlock'
import { readyText, useReadyActions, useRecent } from '@/components/ReadyShelf'
import { useToast } from '@/hooks/useToast'
import { useMyList } from '@/hooks/useMyList'
import { serverConfig, serverConfigChanged } from '@/lib/server'
import type { Anime, ServerConfigView, ServerRecent, ServerStatus, ServerTracked } from '@/types'

const CLEARED = 'ready_cleared_at'
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })

/** One row of a list on this page: picture, title, what it is now, and the buttons. Remove opens the server's own "Remove from server" check below it. */
function Row({ cover, title, line, badge, actions, remove }: { cover: string | null; title: string; line: ReactNode; badge?: ReactNode; actions: ReactNode; remove?: ReactNode }) {
  return (
    <li className="space-y-2 rounded-card border border-border bg-bg-1 p-3">
      <div className="flex items-center gap-3">
        <div className="h-[72px] w-[48px] shrink-0 overflow-hidden rounded-[4px] bg-bg-2">{cover && <img src={cover} alt="" loading="lazy" className="h-full w-full object-cover" />}</div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-text-1">{title} {badge}</p>
          <div className="text-xs text-text-2">{line}</div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">{actions}</div>
      </div>
      {remove}
    </li>
  )
}

/**
 * The Server tab: what is downloading (progress, time left), what is ready to watch (with Play), what was asked for —
 * coming when released, picked for you, other requests — and the disk space clean-up. Removing uses the same
 * "Remove from server" check as the title page.
 */
export default function Server() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const [config, setConfig] = useState<ServerConfigView | null | undefined>(undefined)
  const recent = useRecent()
  const { open, play } = useReadyActions()
  const [cleared, setCleared] = useState(() => localStorage.getItem(CLEARED) ?? '')
  const [tracked, setTracked] = useState<ServerTracked[]>([])
  const [rows, setRows] = useState<Record<number, Anime | null>>({})
  const [statuses, setStatuses] = useState<Record<number, ServerStatus>>({})
  const [releases, setReleases] = useState<Record<number, string>>({})
  const [removing, setRemoving] = useState<string | null>(null)
  const [readyIds, setReadyIds] = useState<Record<string, number>>({})
  /** Sonarr / Radarr that did not answer just now: one banner for the page, and no "nothing here" text under it. */
  const [down, setDown] = useState<string[]>([])
  const { seen } = useMyList()

  useEffect(() => { serverConfig().then(setConfig) }, [])
  const load = useCallback(async () => {
    const c = await serverConfig()
    Promise.all((['sonarr', 'radarr'] as const).filter(s => c?.[s]).map(async s => (await window.api.server.test(s).catch(() => null))?.ok ? null : s === 'sonarr' ? 'Sonarr' : 'Radarr'))
      .then(l => setDown(l.filter(Boolean) as string[]))
    const t = await window.api.server.tracked().catch(() => null)
    if (!t) return
    setTracked(t.requests)
    const ids = t.requests.map(r => r.animeId)
    const [found, st, sched] = await Promise.all([
      Promise.all(ids.map(id => window.api.db.getAnime(id).catch(() => null))),
      window.api.server.statuses(ids).catch((): Record<number, ServerStatus> => Object.fromEntries(t.requests.map(r => [r.animeId, { service: r.service, state: 'error' } as ServerStatus]))),
      window.api.db.getAiringSchedule(new Date(Date.now() - 400 * 86_400_000).toISOString(), new Date(Date.now() + 730 * 86_400_000).toISOString()).catch(() => []),
    ])
    setRows(Object.fromEntries(ids.map((id, i) => [id, found[i]])))
    setStatuses(st)
    setReleases(Object.fromEntries(sched.filter(s => s.episode === 1 && ids.includes(s.anime_id)).map(s => [s.anime_id, s.airing_at])))
  }, [])
  useEffect(() => { load() }, [load])

  if (config === undefined) return null
  if (!config?.sonarr && !config?.radarr) return (
    <div className="mx-auto max-w-3xl space-y-3">
      <h1 className="font-display text-3xl font-black text-text-1">Server</h1>
      <p className="text-sm text-text-3">No home server is set up yet. Connect Sonarr, Radarr and Jellyfin in <Link to="/settings?tab=server" className="text-accent hover:underline">Settings → Home server</Link>.</p>
    </div>
  )

  const done = () => { setRemoving(null); serverConfigChanged(); load() }
  const removeFor = (key: string, animeId: number, mediaType: string | undefined, service: 'sonarr' | 'radarr') => removing === key && animeId
    ? <RemovePanel animeId={animeId} anime={mediaType === 'anime'} name={service === 'radarr' ? 'Radarr' : 'Sonarr'} onClose={() => setRemoving(null)} onRemoved={done} />
    : undefined
  const removeBtn = (key: string) => <button onClick={() => setRemoving(r => r === key ? null : key)} className={`${quiet} hover:text-status-dropped`}>Remove…</button>

  // Ready to watch
  const ready = (recent ?? []).filter(r => !cleared || r.at > cleared)
  const readyRow = (r: ServerRecent) => {
    const key = `ready-${r.service}-${r.ref}`, id = r.animeId || readyIds[key]
    return (
      <Row key={key} cover={r.cover} title={r.title} line={<>{readyText(r)} · arrived {day(r.at)}</>}
        badge={<>{tracked.some(t => t.via === 'pick' && t.service === r.service && t.ref === r.ref) && <Picked />}{seen({ id: r.animeId || null, type: r.service === 'radarr' ? 'movie' : 'tv', tmdbId: r.tmdbId }) && <Seen />}</>}
        actions={<>
          <button onClick={() => play(r)} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>▶ Play</button>
          <button onClick={() => open(r)} className={quiet}>Open</button>
          {r.animeId ? removeBtn(key) : r.tmdbId ? <button onClick={async () => {
            const saved = await window.api.tmdb.ensure(r.service === 'radarr' ? 'movie' : 'tv', r.tmdbId!).catch(() => null)
            if (saved?.ok) { setReadyIds(m => ({ ...m, [key]: saved.id })); setRemoving(key) } else toast(`${r.title} is not in Home Media yet — open it from search to remove it`)
          }} className={`${quiet} hover:text-status-dropped`}>Remove…</button> : null}
        </>}
        remove={removeFor(key, id, r.mediaType, r.service)} />
    )
  }

  // Asked for: coming when released, picked for you, other requests (not ready yet, or gone from the server)
  const requestRow = (t: ServerTracked) => {
    const row = rows[t.animeId], st = statuses[t.animeId], key = `req-${t.service}-${t.ref}`
    const unreleased = row?.airing_status === 'NOT_YET_RELEASED'
    const release = releases[t.animeId]
    const line = !st ? 'Not on the server any more' : `${liveLine(st, { unreleased, asked: false }).text}${unreleased && release ? ` · out ${day(release)}` : ''}`
    // Dismissed only once the server has taken it off (or does not have it): a failed remove keeps the row, to try again.
    const notInterested = async () => {
      const now = await window.api.server.status(t.animeId).catch(() => null)
      const r = now?.state === 'present' ? await window.api.server.remove(t.animeId, 'movie').catch(() => null)
        : now?.state === 'absent' ? { ok: true, message: '' } : null
      if (!r?.ok) { toast(`${t.title}: ${r?.message ?? now?.note ?? `could not reach ${t.service === 'radarr' ? 'Radarr' : 'Sonarr'}`} — nothing was changed`); return }
      await window.api.server.dismiss(t.service, t.ref, true)
      toast(`${t.title} — removed, and it will not be picked again`)
      done()
    }
    return (
      <Row key={key} cover={row?.cover_url ?? null} title={t.title} line={line} badge={<>{t.via === 'pick' && <Picked />}{seen({ id: t.animeId }) && <Seen />}</>}
        actions={<>
          <button onClick={() => navigate(`/anime/${t.animeId}`)} className={quiet}>Open</button>
          {t.via === 'pick' ? <button onClick={notInterested} className={`${quiet} hover:text-status-dropped`}>Not interested</button>
            : st ? removeBtn(key) : <button onClick={() => window.api.server.dismiss(t.service, t.ref).then(load)} className={quiet}>Forget</button>}
        </>}
        remove={removeFor(key, t.animeId, row?.media_type, t.service)} />
    )
  }
  const waiting = tracked.filter(t => { const s = statuses[t.animeId]; return !s || !s.have || s.downloading != null })
  const comingSoon = waiting.filter(t => t.via === 'upcoming' || rows[t.animeId]?.airing_status === 'NOT_YET_RELEASED')
  const picks = tracked.filter(t => t.via === 'pick' && !comingSoon.includes(t))
  const asked = waiting.filter(t => t.via === 'get' && !comingSoon.includes(t))

  const section = (title: string, sub: string, items: ReactNode[], empty: string, extra?: ReactNode) => (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex-1"><h2 className="font-display text-xl font-bold text-text-1">{title}</h2><p className="text-sm text-text-3">{sub}</p></div>
        {extra}
      </div>
      {items.length ? <ul className="space-y-2">{items}</ul> : <p className="text-sm text-text-3">{down.length ? 'Shown once your server answers.' : empty}</p>}
    </section>
  )

  return (
    <div className="mx-auto max-w-4xl space-y-10">
      <h1 className="font-display text-3xl font-black text-text-1">Server</h1>
      {down.length > 0 && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-card border border-status-dropped/40 bg-status-dropped/10 px-4 py-3 text-sm text-text-1">
          <span className="flex-1">Can't reach {down.join(' and ')} right now.</span>
          <button onClick={() => { setDown([]); load() }} className={quiet}>Retry</button>
          <Link to="/settings?tab=server" className={quiet}>Settings</Link>
        </div>
      )}
      <Downloads embedded />
      {section('Ready to watch', 'Downloaded in the last two weeks. Play uses your own file from Jellyfin.', recent === null ? [] : ready.map(readyRow),
        recent === null ? 'Asking your home server…' : 'Nothing new arrived in the last two weeks.',
        ready.length > 0 && <button onClick={() => { const at = new Date().toISOString(); localStorage.setItem(CLEARED, at); setCleared(at) }} className={quiet} title="Hide these from this list (nothing is deleted)">Clear list</button>)}
      {section('Coming when released', "Movies you asked for before they are out: Radarr downloads each one on release and you get a notification.", comingSoon.map(requestRow),
        'Nothing yet — use "Get it when it\'s out" on a movie that is not out yet, or in the Coming soon rows.')}
      {section('Picked for you', 'Asked for automatically (Settings → Home server → Automatic picks). Not interested removes it and it is never picked again.', picks.map(requestRow),
        'No automatic picks yet.')}
      {section('Asked for', 'What you asked for with Get that is not ready yet.', asked.map(requestRow), 'Everything you asked for is ready.')}
      <section className="space-y-3">
        <h2 className="font-display text-xl font-bold text-text-1">Space</h2>
        <AutoClean />
      </section>
    </div>
  )
}

const Seen = () => <span className="ml-1 rounded bg-status-completed/15 px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase tracking-wide text-status-completed">✓ Seen</span>
const Picked = () => <span className="ml-1 rounded bg-accent/15 px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase tracking-wide text-accent">Picked for you</span>

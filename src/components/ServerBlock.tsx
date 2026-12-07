import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { useToast } from '@/hooks/useToast'
import { mediaTypeOf } from '@/lib/media'
import { serverConfig, serverConfigChanged, serverLabel, serverScope } from '@/lib/server'
import { displayTitle } from '@/lib/title'
import type { Anime, ServerConfigView, ServerStatus } from '@/types'

/**
 * Title page: what the home server has of this title, and a button to ask for it. Renders nothing (and asks nothing)
 * unless the matching service — Radarr for a movie, Sonarr for a TV show or an anime — is set up.
 * `onEpisodes` gets the episode numbers whose file is on the server, for the ticks on the episode cards.
 */
export default function ServerBlock({ anime, onEpisodes }: { anime: Anime; onEpisodes: (episodes: Set<number>) => void }) {
  const { toast } = useToast()
  const kind = mediaTypeOf(anime), service = kind === 'movie' ? 'radarr' : 'sonarr', name = kind === 'movie' ? 'Radarr' : 'Sonarr'
  const [config, setConfig] = useState<ServerConfigView | null>(null)
  const [status, setStatus] = useState<ServerStatus | null>(null)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const target = config?.[service]

  useEffect(() => { serverConfig().then(setConfig) }, [])
  const load = useCallback(async () => {
    const s = await window.api.server.status(anime.id).catch(() => null)
    setStatus(s); onEpisodes(new Set(s?.episodes ?? []))
    return s
  }, [anime.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setStatus(null); setAsking(false); onEpisodes(new Set())
    if (!target || !anime.id) return
    let live = true
    window.api.server.status(anime.id).then(s => { if (live) { setStatus(s); onEpisodes(new Set(s?.episodes ?? [])) } }).catch(() => {})
    return () => { live = false }
  }, [!!target, anime.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!target || !status || status.state === 'off') return null

  const folder = kind === 'anime' ? target.rootAnime ?? target.root : target.root
  const request = async () => {
    setBusy(true)
    try {
      const r = await window.api.server.request(anime.id)
      toast(r.message)
      setAsking(false)
      serverConfigChanged() // My List's remembered badges are out of date now
      await load()
    } catch { toast(`Could not reach ${name}`) } finally { setBusy(false) }
  }

  return (
    <div className="max-w-xl space-y-2 rounded-card border border-border bg-bg-0/60 p-3 text-sm backdrop-blur">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[11px] font-bold uppercase tracking-wide text-text-3">Home server</span>
        {status.state === 'present' && (<>
          <span title={serverScope(status)} className={`font-semibold ${status.have ? 'text-status-completed' : 'text-text-1'}`}>{serverLabel(status)}</span>
          {status.scope !== 'movie' && <span className="text-text-2" title={serverScope(status)}>{status.have} of {status.total} episodes downloaded{status.scope === 'series' && kind === 'anime' ? ' (whole series)' : ''}</span>}
          {status.scope === 'movie' && <span className="text-text-2">{status.have ? 'Downloaded' : status.downloading != null ? 'Downloading' : 'Not downloaded yet'}</span>}
          <span className="text-text-3">{status.monitored ? `${name} is watching for it` : `Not monitored in ${name}`}</span>
        </>)}
        {status.state === 'absent' && (<>
          <span className="text-text-2">Not on your server</span>
          {!asking && <button onClick={() => setAsking(true)} className="rounded-[4px] bg-accent px-3 py-1 text-xs font-bold uppercase tracking-wide text-white hover:bg-accent-hover">Get this</button>}
        </>)}
        {status.state === 'unmatched' && <span className="text-text-2">Not matched — {status.note}</span>}
        {status.state === 'error' && <span className="text-status-dropped">{status.note}</span>}
      </div>
      {asking && status.state === 'absent' && (
        !folder || !target.profile ? (
          <p className="text-xs text-text-2">Pick a folder and a quality for {name} in <Link to="/settings?tab=server" className="text-accent hover:underline">Settings → Home server</Link> first.</p>
        ) : (
          <div className="space-y-2 border-t border-border pt-2">
            <p className="text-xs text-text-2">
              Add <span className="font-semibold text-text-1">{displayTitle(anime)}</span> to {name}? Folder <span className="font-mono text-text-1">{folder}</span>, quality <span className="text-text-1">{target.profileName ?? `profile ${target.profile}`}</span>.
              {' '}{kind === 'movie' ? `${name} starts looking for it straight away.`
                : `${name} adds the whole series${kind === 'anime' ? ' — every season, not only this one —' : ''} and starts looking for the episodes straight away.`}
            </p>
            <div className="flex gap-2">
              <button onClick={request} disabled={busy} className="rounded-[4px] bg-accent px-3 py-1 text-xs font-bold uppercase tracking-wide text-white hover:bg-accent-hover disabled:opacity-50">{busy ? 'Sending…' : `Add to ${name}`}</button>
              <button onClick={() => setAsking(false)} disabled={busy} className="rounded-[4px] border border-border px-3 py-1 text-xs font-semibold text-text-2 hover:text-text-1">Cancel</button>
            </div>
          </div>
        )
      )}
    </div>
  )
}

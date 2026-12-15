import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useToast } from '@/hooks/useToast'
import { mediaTypeOf } from '@/lib/media'
import { checkLocal, serverConfig, serverConfigChanged, serverLabel, serverScope, spaceText, timeLeft } from '@/lib/server'
import { displayTitle } from '@/lib/title'
import RemovePanel, { btn, quiet, seasonName } from './RemovePanel'
import type { Anime, ServerConfigView, ServerPlan, ServerStatus } from '@/types'

const POLL_MS = 15_000

/**
 * What to say about a title that is on the server's list: downloading (with % and time left), ready, or not there yet
 * and why. `asked`: Get was pressed on this page a moment ago (the server is still searching).
 */
export function liveLine(s: ServerStatus, o: { unreleased: boolean; asked: boolean }): { state: 'downloading' | 'ready' | 'waiting'; text: string } {
  if (s.downloading != null) {
    const left = timeLeft(s.timeleft ?? null)
    return { state: 'downloading', text: `Downloading ${s.downloading}%${left ? ` · ${left} left` : ''}` }
  }
  if (s.have) return { state: 'ready', text: s.scope === 'movie' || s.have === s.total ? 'Ready to watch' : `Ready to watch — ${s.have} of ${s.total} episodes` }
  if (o.unreleased) return { state: 'waiting', text: "Not released yet — it downloads by itself when it's out, and you get a notification" }
  if (o.asked) return { state: 'waiting', text: 'Searching for a copy…' }
  return { state: 'waiting', text: "No copy found yet — it'll download automatically when one appears" }
}

/**
 * Title page: what the home server has of this title, a button to ask for it (with the room left on the server and,
 * for a series, which seasons), more seasons of a series that is there, and removing it from the server. Renders
 * nothing (and asks nothing) unless the matching service — Radarr for a movie, Sonarr for a TV show or an anime — is
 * set up. `onEpisodes` gets the episode numbers whose file is on the server, for the ticks on the episode cards.
 * Once asked for, it follows the title live (every 15 s while the window is visible): searching → downloading with %
 * and time left → "Ready — Play" (`nextEp`: the episode Play starts at; the home-server player).
 */
/** `onReady`: whether this box offers Play (the server has the file), so the page's hero offers the same Play. */
export default function ServerBlock({ anime, onEpisodes, nextEp = 1, onReady }: { anime: Anime; onEpisodes: (episodes: Set<number>) => void; nextEp?: number; onReady?: (ready: boolean) => void }) {
  const { toast } = useToast()
  const navigate = useNavigate()
  // An anime movie goes to Radarr too (matched with its TMDB movie in the main process).
  const kind = mediaTypeOf(anime), film = kind === 'movie' || (kind === 'anime' && anime.format === 'MOVIE')
  const service = film ? 'radarr' : 'sonarr', name = film ? 'Radarr' : 'Sonarr'
  const unreleased = film && anime.airing_status === 'NOT_YET_RELEASED'
  const [config, setConfig] = useState<ServerConfigView | null>(null)
  const [status, setStatus] = useState<ServerStatus | null>(null)
  /** The open panel: asking for the title, more seasons of it, or removing it. */
  const [panel, setPanel] = useState<'get' | 'more' | 'remove' | null>(null)
  const [plan, setPlan] = useState<ServerPlan | { ok: false; message: string } | null>(null)
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [future, setFuture] = useState(true)
  const [busy, setBusy] = useState(false)
  const [askedAt, setAskedAt] = useState(0)
  const target = config?.[service]

  const shownId = useRef(anime.id) // the title on screen now: an answer for another one (the page moved on) is dropped
  shownId.current = anime.id
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => { serverConfig().then(setConfig) }, [])
  const load = useCallback(async () => {
    const id = anime.id
    const s = await window.api.server.status(id).catch(() => null)
    if (shownId.current !== id) return
    setStatus(s ?? { service, state: 'off' }) // no answer at all: the block steps aside
    onEpisodes(new Set(s?.episodes ?? []))
  }, [anime.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setStatus(null); setPanel(null); setAskedAt(0); onEpisodes(new Set())
    if (target && anime.id) load()
  }, [!!target, anime.id]) // eslint-disable-line react-hooks/exhaustive-deps
  // Added to / removed from My List (which asks the server): read again.
  useEffect(() => {
    if (!target) return
    const again = () => { setAskedAt(Date.now()); load() }
    window.addEventListener('mylist:server', again)
    return () => window.removeEventListener('mylist:server', again)
  }, [!!target, load]) // eslint-disable-line react-hooks/exhaustive-deps

  // Follow it while something is on its way (downloading, or asked for and nothing there yet); paused while hidden.
  const following = status?.state === 'present' && (status.downloading != null || !status.have)
  useEffect(() => {
    if (!following) return
    const timer = setInterval(() => { if (!document.hidden) load() }, POLL_MS)
    const back = () => { if (!document.hidden) load() }
    document.addEventListener('visibilitychange', back)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back) }
  }, [following, load])
  // Became ready: ask Jellyfin again, so the page's own Play buttons use the file too.
  const ready = status?.state === 'present' && !!status.have && status.downloading == null
  useEffect(() => { if (ready) checkLocal([anime.id], true).catch(() => {}) }, [ready, anime.id])
  useEffect(() => { onReady?.(ready) }, [ready, onReady])

  // Opening a panel asks the server what it would do: the room and the seasons.
  useEffect(() => {
    setPlan(null)
    if (panel !== 'get' && panel !== 'more') return
    const id = anime.id
    box.current?.focus()
    window.api.server.plan(id).catch(() => ({ ok: false as const, reason: 'unreachable' as const, message: `Could not reach ${name}` })).then(p => {
      if (shownId.current !== id) return
      setPlan(p)
      if (p.ok) { setTicked(new Set(p.seasons?.filter(s => s.ticked).map(s => s.season))); setFuture(!!p.releasing && kind !== 'anime') } // an anime entry is one season: later seasons are other entries, so not by default
    })
  }, [panel, anime.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!target || status?.state === 'off') return null

  // The folder the server would use (server:plan); until it answers, mirrors rootFor in electron/home-server.ts: anime →
  // anime folder, a Tamil movie or show (original language 'ta') → Tamil folder.
  const folder = (plan?.ok ? plan.folder : null) ?? (kind === 'anime' ? target.rootAnime ?? target.root : (anime.original_language === 'ta' ? target.rootTamil : undefined) ?? target.root)
  /** Send, say what the server answered, and read the status again. */
  const send = async (work: (id: number) => Promise<{ ok: boolean; message: string }>) => {
    const id = anime.id
    setBusy(true)
    try {
      const r = await work(id)
      toast(r.message)
      serverConfigChanged() // My List's remembered badges are out of date now
      if (r.ok) setAskedAt(Date.now())
      if (shownId.current === id) setPanel(null)
      await load()
    } catch { toast(`Could not reach ${name}`) } finally { setBusy(false) }
  }
  const series = !film
  const seasons = plan?.ok ? plan.seasons ?? [] : []
  const picked = [...ticked].sort((a, b) => a - b)
  const whole = plan?.ok && plan.wholeOnly === true, canAdd = !series || whole || picked.length > 0
  const request = () => send(id => window.api.server.request(id, series && !whole ? { seasons: picked, future } : unreleased ? { via: 'upcoming' } : undefined))
  const more = () => send(id => window.api.server.moreSeasons(id, picked))
  const tick = (n: number, on: boolean) => setTicked(t => { const next = new Set(t); if (on) next.add(n); else next.delete(n); return next })
  const live = status?.state === 'present' ? liveLine(status, { unreleased, asked: Date.now() - askedAt < 3 * 60_000 }) : null
  const canPlay = live?.state === 'ready' // = `ready` above (what onReady reports)
  const playEp = film ? 1 : status?.episodes?.includes(nextEp) ? nextEp : status?.episodes?.[0] ?? nextEp

  const space = plan?.ok ? (
    <p className={`text-xs ${plan.space?.low ? 'font-semibold text-status-onhold' : 'text-text-3'}`}>
      {plan.space?.free != null ? `${spaceText(plan.space)} on the server${plan.space.low ? ' — it is running out of room' : ''}` : 'Free space on the server: space unknown'}
    </p>
  ) : null
  const seasonList = (
    <fieldset className="space-y-1">
      <legend className="text-xs text-text-3">{panel === 'more' ? 'Seasons to add:' : 'Seasons to get:'}</legend>
      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {seasons.map(s => {
          const there = panel === 'more' && s.monitored
          return (
            <label key={s.season} className={`flex items-center gap-1.5 text-xs ${there ? 'text-text-3' : 'text-text-1'}`}>
              <input type="checkbox" className="h-3.5 w-3.5 accent-accent" disabled={there || busy} checked={there || ticked.has(s.season)} onChange={e => tick(s.season, e.target.checked)} />
              {seasonName(s.season)}
              <span className="text-text-3">
                {panel === 'more' ? `${s.have ?? 0}${s.episodes ? ` of ${s.episodes}` : ''} downloaded${there ? ', watched for' : ''}` : s.episodes ? `${s.episodes} episodes` : ''}
              </span>
            </label>
          )
        })}
      </div>
    </fieldset>
  )

  // The box is there from the start (one line while the server is asked), so the page does not jump when the answer comes.
  return (
    <div className="max-w-xl space-y-2 rounded-card border border-border bg-bg-0/60 p-3 text-sm backdrop-blur">
      <div aria-live="polite" className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-[11px] font-bold uppercase tracking-wide text-text-3">Home server</span>
        {!status && <span className="text-text-3">Checking…</span>}
        {status?.state === 'present' && (<>
          {live?.state !== 'downloading' && <span title={serverScope(status)} className={`font-semibold ${status.have ? 'text-status-completed' : 'text-text-1'}`}>{serverLabel(status)}</span>}
          {status.scope !== 'movie' && (
            <span className="text-text-2" title={serverScope(status)}>
              {status.have} of {status.total} episodes downloaded
              {status.scope === 'seasons' ? ` (season${status.seasons?.length === 1 ? '' : 's'} ${status.seasons?.join(', ')})` : status.scope === 'series' && kind === 'anime' ? ' (whole series)' : ''}
            </span>
          )}
          <span className="text-text-3">{status.monitored ? `${name} is watching for it` : `Not monitored in ${name}`}</span>
          {!panel && (<>
            {series && <button onClick={() => setPanel('more')} className={quiet}>Get more seasons</button>}
            <button onClick={() => setPanel('remove')} className={`${quiet} hover:text-status-dropped`}>Remove from server</button>
          </>)}
        </>)}
        {status?.state === 'absent' && (<>
          <span className="text-text-2">{unreleased ? 'Not released yet' : 'Not on your server'}</span>
          {!panel && <button onClick={() => setPanel('get')} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>{unreleased ? "Get it when it's out" : 'Get'}</button>}
        </>)}
        {status?.state === 'unmatched' && <span className="text-text-2">Not matched — {status.note}</span>}
        {status?.state === 'error' && (<>
          <span className="text-status-dropped">{status.note}</span>
          <button onClick={() => load()} className={quiet}>Retry</button>
        </>)}
      </div>

      {/* Get it, then watch it: where the request is now. */}
      {live && (
        <div className="space-y-1.5 border-t border-border pt-2" role="status">
          <div className="flex flex-wrap items-center gap-3">
            <span className={`text-sm font-semibold ${live.state === 'ready' ? 'text-status-completed' : live.state === 'downloading' ? 'text-text-1' : 'text-text-2'}`}>{live.text}</span>
            {canPlay && (
              <button onClick={() => navigate(`/play/${anime.id}/${playEp}`)} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>
                ▶ Play{film ? '' : ` E${playEp}`}
              </button>
            )}
          </div>
          {live.state === 'downloading' && (
            <div role="progressbar" aria-label={`${displayTitle(anime)} download`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={status!.downloading!} className="h-1.5 w-full overflow-hidden rounded-full bg-bg-2">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${status!.downloading}%` }} />
            </div>
          )}
        </div>
      )}

      {panel === 'get' && status?.state === 'absent' && (
        !folder || !target.profile ? (
          <p className="text-xs text-text-2">Pick a folder and a quality for {name} in <Link to="/settings?tab=server" className="text-accent hover:underline">Settings → Home server</Link> first.</p>
        ) : (
          <div ref={box} tabIndex={-1} role="group" aria-label={`Add to ${name}?`} className="space-y-2 border-t border-border pt-2 focus:outline-none">
            <p className="text-xs text-text-2">
              Add <span className="font-semibold text-text-1">{displayTitle(anime)}</span> to {name}? Folder <span className="font-mono text-text-1">{folder}</span>, quality <span className="text-text-1">{target.profileName ?? `profile ${target.profile}`}</span>.
              {' '}{unreleased ? `${name} watches for it and downloads it when it is released; you get a notification when it is ready to watch.`
                : film ? `${name} starts looking for it straight away.` : whole ? `${name} starts looking for the episodes straight away.` : `${name} starts looking for the seasons ticked below straight away; the others are left alone.`}
            </p>
            {!plan && <p className="text-xs text-text-3" role="status">Asking {name}…</p>}
            {plan && !plan.ok && <p className="text-xs text-status-dropped" role="alert">{plan.message}</p>}
            {space}
            {plan?.ok && plan.wholeOnly && <p className="text-xs text-status-onhold">Your Sonarr is version 3: season choice needs version 4, the whole series will be added.</p>}
            {plan?.ok && series && !plan.wholeOnly && (<>
              {seasonList}
              {kind === 'anime' && (plan.entrySeason != null
                ? <p className="text-xs text-text-3">This entry is {seasonName(plan.entrySeason).toLowerCase()} of the series on the server. The other seasons belong to other entries of your list — tick them only if you want them too.</p>
                : <p className="text-xs text-status-onhold">Home Media could not tell which season of the series this entry is — pick the season(s) to get.</p>)}
              {plan.releasing && (
                <label className="flex items-center gap-1.5 text-xs text-text-1">
                  <input type="checkbox" className="h-3.5 w-3.5 accent-accent" checked={future} disabled={busy} onChange={e => setFuture(e.target.checked)} />
                  Also get new episodes as they air, including future seasons
                  <span className="text-text-3">(on: every season that starts later is downloaded too; off: only the ticked seasons, whose episodes still to come arrive either way)</span>
                </label>
              )}
            </>)}
            <div className="flex gap-2">
              <button onClick={request} disabled={busy || !plan?.ok || !canAdd} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>{busy ? 'Sending…' : `Add to ${name}`}</button>
              <button onClick={() => setPanel(null)} disabled={busy} className={quiet}>Cancel</button>
              {plan?.ok && !canAdd &&<span className="self-center text-xs text-text-3">Tick at least one season.</span>}
            </div>
          </div>
        )
      )}

      {panel === 'more' && status?.state === 'present' && (
        <div ref={box} tabIndex={-1} role="group" aria-label="Get more seasons" className="space-y-2 border-t border-border pt-2 focus:outline-none">
          {!plan && <p className="text-xs text-text-3" role="status">Asking {name}…</p>}
          {plan && !plan.ok && <p className="text-xs text-status-dropped" role="alert">{plan.message}</p>}
          {plan?.ok && (<>
            {space}
            {seasonList}
            {kind === 'anime' && <p className="text-xs text-text-3">{plan.entrySeason != null ? `This entry is ${seasonName(plan.entrySeason).toLowerCase()}. ` : ''}The other seasons belong to other entries of your list.</p>}
            {seasons.every(s => s.monitored) && <p className="text-xs text-text-3">{name} is already watching for every season.</p>}
          </>)}
          <div className="flex gap-2">
            <button onClick={more} disabled={busy || !plan?.ok || !picked.length} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>{busy ? 'Sending…' : 'Get these seasons'}</button>
            <button onClick={() => setPanel(null)} disabled={busy} className={quiet}>Cancel</button>
          </div>
        </div>
      )}

      {panel === 'remove' && <RemovePanel animeId={anime.id} anime={kind === 'anime' && !film} name={name} onClose={() => setPanel(null)} onRemoved={() => { setPanel(null); load() }} />}
    </div>
  )
}

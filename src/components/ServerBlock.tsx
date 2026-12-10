import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useToast } from '@/hooks/useToast'
import { mediaTypeOf } from '@/lib/media'
import { fmtBytes, serverConfig, serverConfigChanged, serverLabel, serverScope, spaceText } from '@/lib/server'
import { displayTitle } from '@/lib/title'
import type { Anime, ElectronAPI, ServerConfigView, ServerPlan, ServerRemoveOption, ServerStatus } from '@/types'

type Removal = Awaited<ReturnType<ElectronAPI['server']['removePlan']>>
const seasonName = (n: number) => n ? `Season ${n}` : 'Specials'
const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
const removeLabel = (o: ServerRemoveOption, anime: boolean) =>
  `${o.scope === 'movie' ? 'The movie' : o.scope === 'series' ? (anime ? 'The whole series — every season' : 'The whole show') : seasonName(o.season ?? 0)} — ${files(o.files)}${o.size ? `, ${fmtBytes(o.size)}` : ''}`
const btn = 'rounded-[4px] px-3 py-1 text-xs font-bold uppercase tracking-wide disabled:opacity-50'
const quiet = 'rounded-[4px] border border-border px-3 py-1 text-xs font-semibold text-text-2 hover:text-text-1 disabled:opacity-50'

/**
 * Title page: what the home server has of this title, a button to ask for it (with the room left on the server and,
 * for a series, which seasons), more seasons of a series that is there, and removing it from the server. Renders
 * nothing (and asks nothing) unless the matching service — Radarr for a movie, Sonarr for a TV show or an anime — is
 * set up. `onEpisodes` gets the episode numbers whose file is on the server, for the ticks on the episode cards.
 */
export default function ServerBlock({ anime, onEpisodes }: { anime: Anime; onEpisodes: (episodes: Set<number>) => void }) {
  const { toast } = useToast()
  const kind = mediaTypeOf(anime), service = kind === 'movie' ? 'radarr' : 'sonarr', name = kind === 'movie' ? 'Radarr' : 'Sonarr'
  const [config, setConfig] = useState<ServerConfigView | null>(null)
  const [status, setStatus] = useState<ServerStatus | null>(null)
  /** The open panel: asking for the title, more seasons of it, or removing it. */
  const [panel, setPanel] = useState<'get' | 'more' | 'remove' | null>(null)
  const [plan, setPlan] = useState<ServerPlan | { ok: false; message: string } | null>(null)
  const [ticked, setTicked] = useState<Set<number>>(new Set())
  const [future, setFuture] = useState(true)
  const [removal, setRemoval] = useState<Removal | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const target = config?.[service]

  const shownId = useRef(anime.id) // the title on screen now: an answer for another one (the page moved on) is dropped
  shownId.current = anime.id
  const box = useRef<HTMLDivElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)

  useEffect(() => { serverConfig().then(setConfig) }, [])
  const load = useCallback(async () => {
    const id = anime.id
    const s = await window.api.server.status(id).catch(() => null)
    if (shownId.current !== id) return
    setStatus(s ?? { service, state: 'off' }) // no answer at all: the block steps aside
    onEpisodes(new Set(s?.episodes ?? []))
  }, [anime.id]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setStatus(null); setPanel(null); onEpisodes(new Set())
    if (target && anime.id) load()
  }, [!!target, anime.id]) // eslint-disable-line react-hooks/exhaustive-deps

  // Opening a panel asks the server what it would do: the room and the seasons, or exactly what would be deleted.
  useEffect(() => {
    setPlan(null); setRemoval(null); setChoice(null)
    if (!panel) return
    const id = anime.id
    const failed = { ok: false as const, reason: 'unreachable' as const, message: `Could not reach ${name}` }
    if (panel === 'remove') {
      cancel.current?.focus() // never the button that deletes
      window.api.server.removePlan(id).catch(() => failed).then(r => {
        if (shownId.current !== id) return
        setRemoval(r) // nothing is chosen for the user, even when there is one choice: Delete stays off until they pick
      })
    } else {
      box.current?.focus()
      window.api.server.plan(id).catch(() => failed).then(p => {
        if (shownId.current !== id) return
        setPlan(p)
        if (p.ok) { setTicked(new Set(p.seasons?.filter(s => s.ticked).map(s => s.season))); setFuture(!!p.releasing && kind !== 'anime') } // an anime entry is one season: later seasons are other entries, so not by default
      })
    }
  }, [panel, anime.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!target || status?.state === 'off') return null

  // Mirrors rootFor in electron/home-server.ts: anime → anime folder, Tamil (original language 'ta') → Tamil folder.
  const folder = kind === 'anime' ? target.rootAnime ?? target.root : (anime.original_language === 'ta' ? target.rootTamil : undefined) ?? target.root
  /** Send, say what the server answered, and read the status again. */
  const send = async (work: (id: number) => Promise<{ ok: boolean; message: string }>) => {
    const id = anime.id
    setBusy(true)
    try {
      const r = await work(id)
      toast(r.message)
      serverConfigChanged() // My List's remembered badges are out of date now
      if (shownId.current === id) setPanel(null)
      await load()
    } catch { toast(`Could not reach ${name}`) } finally { setBusy(false) }
  }
  const series = kind !== 'movie'
  const seasons = plan?.ok ? plan.seasons ?? [] : []
  const picked = [...ticked].sort((a, b) => a - b)
  const whole = plan?.ok && plan.wholeOnly === true, canAdd = !series || whole || picked.length > 0
  const request = () => send(id => window.api.server.request(id, series && !whole ? { seasons: picked, future } : undefined))
  const more = () => send(id => window.api.server.moreSeasons(id, picked))
  const option = removal?.ok && choice !== null ? removal.options[choice] : undefined
  const remove = () => option && send(id => window.api.server.remove(id, option.scope, option.season))
  const tick = (n: number, on: boolean) => setTicked(t => { const next = new Set(t); if (on) next.add(n); else next.delete(n); return next })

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
          <span title={serverScope(status)} className={`font-semibold ${status.have ? 'text-status-completed' : 'text-text-1'}`}>{serverLabel(status)}</span>
          {status.scope !== 'movie' && (
            <span className="text-text-2" title={serverScope(status)}>
              {status.have} of {status.total} episodes downloaded
              {status.scope === 'seasons' ? ` (season${status.seasons?.length === 1 ? '' : 's'} ${status.seasons?.join(', ')})` : status.scope === 'series' && kind === 'anime' ? ' (whole series)' : ''}
            </span>
          )}
          {status.scope === 'movie' && <span className="text-text-2">{status.have ? 'Downloaded' : status.downloading != null ? 'Downloading' : 'Not downloaded yet'}</span>}
          <span className="text-text-3">{status.monitored ? `${name} is watching for it` : `Not monitored in ${name}`}</span>
          {!panel && (<>
            {series && <button onClick={() => setPanel('more')} className={quiet}>Get more seasons</button>}
            <button onClick={() => setPanel('remove')} className={`${quiet} hover:text-status-dropped`}>Remove from server</button>
          </>)}
        </>)}
        {status?.state === 'absent' && (<>
          <span className="text-text-2">Not on your server</span>
          {!panel && <button onClick={() => setPanel('get')} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>Get this</button>}
        </>)}
        {status?.state === 'unmatched' && <span className="text-text-2">Not matched — {status.note}</span>}
        {status?.state === 'error' && <span className="text-status-dropped">{status.note}</span>}
      </div>

      {panel === 'get' && status?.state === 'absent' && (
        !folder || !target.profile ? (
          <p className="text-xs text-text-2">Pick a folder and a quality for {name} in <Link to="/settings?tab=server" className="text-accent hover:underline">Settings → Home server</Link> first.</p>
        ) : (
          <div ref={box} tabIndex={-1} role="group" aria-label={`Add to ${name}?`} className="space-y-2 border-t border-border pt-2 focus:outline-none">
            <p className="text-xs text-text-2">
              Add <span className="font-semibold text-text-1">{displayTitle(anime)}</span> to {name}? Folder <span className="font-mono text-text-1">{folder}</span>, quality <span className="text-text-1">{target.profileName ?? `profile ${target.profile}`}</span>.
              {' '}{kind === 'movie' ? `${name} starts looking for it straight away.` : whole ? `${name} starts looking for the episodes straight away.` : `${name} starts looking for the seasons ticked below straight away; the others are left alone.`}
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

      {panel === 'remove' && (
        <div role="alertdialog" aria-label="Remove from server" className="space-y-2 border-t border-border pt-2">
          {!removal && <p className="text-xs text-text-3" role="status">Asking {name} what is there…</p>}
          {removal && !removal.ok && <p className="text-xs text-status-dropped" role="alert">{removal.message}</p>}
          {removal?.ok && (<>
            <p className="text-xs text-text-2">Delete <span className="font-semibold text-text-1">{removal.title}</span> from your server? Choose what to delete:</p>
            <div className="space-y-1">
              {removal.options.map((o, i) => (
                <label key={`${o.scope}${o.season ?? ''}`} className="flex items-center gap-1.5 text-xs text-text-1">
                  <input type="radio" name="server-remove" className="h-3.5 w-3.5 accent-accent" checked={choice === i} disabled={busy} onChange={() => setChoice(i)} />
                  {removeLabel(o, kind === 'anime')}
                </label>
              ))}
            </div>
            {option && (
              <p className="text-xs font-semibold text-status-dropped">
                This deletes {files(option.files)}{option.size ? ` (${fmtBytes(option.size)})` : ''} of {removal.title}
                {option.scope === 'season' ? ` — ${seasonName(option.season ?? 0).toLowerCase()} —` : option.scope === 'series' ? ' — every season —' : ''} from the server's disk
                {option.scope === 'season' ? `, and ${name} stops watching for that season` : `, and takes it off ${name}'s list`}. It cannot be undone.
              </p>
            )}
            {option?.shared && (
              <p className="text-xs font-semibold text-status-onhold">
                {option.scope === 'series'
                  ? `The series on the server is shared by the seasons in your list: their files are deleted too${option.others?.length ? ` — ${option.others.join(', ')}` : ''}.`
                  : `This season on the server is — or may be — shared with another entry of your list, whose files are deleted too${option.others?.length ? ` — ${option.others.join(', ')}` : ''}.`}
              </p>
            )}
            {removal.downloading && <p className="text-xs font-semibold text-status-onhold">A download of this title is in progress — when it finishes it will be imported again. Remove it from the queue in {name} if you do not want that.</p>}
            <p className="text-xs text-text-3">Your Home Media list, progress and history are not changed.</p>
          </>)}
          <div className="flex gap-2">
            <button ref={cancel} onClick={() => setPanel(null)} disabled={busy} className={quiet}>Cancel</button>
            <button onClick={remove} disabled={busy || !option} className={`${btn} border border-status-dropped text-status-dropped hover:bg-status-dropped hover:text-white`}>{busy ? 'Deleting…' : 'Delete from server'}</button>
          </div>
        </div>
      )}
    </div>
  )
}

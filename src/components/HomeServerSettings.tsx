import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { capsText, fmtBytes, playCaps, serverConfigChanged, spaceText } from '@/lib/server'
import { tmdbHasKey } from '@/lib/media'
import { PICK_DEFAULTS, checkLog, loadPickSettings, pickRule, savePickSettings, PICK_LOG, type PickLog, type PickSettings } from '@/lib/picks'
import type { ElectronAPI, PlayCaps,ServerCleanSettings, ServerCleanView, ServerConfigView, ServerName, ServerServiceView } from '@/types'

const INFO: Record<ServerName, { name: string; example: string; does: string; key: string }> = {
  sonarr: { name: 'Sonarr', example: 'http://192.168.1.50:8989', does: 'TV shows and anime: keeps a list of what you want and gets the episodes.', key: 'In Sonarr: Settings → General → API Key.' },
  radarr: { name: 'Radarr', example: 'http://192.168.1.50:7878', does: 'Movies: keeps a list of what you want and gets them.', key: 'In Radarr: Settings → General → API Key.' },
  jellyfin: { name: 'Jellyfin', example: 'http://192.168.1.50:8096', does: 'Plays the files: titles that are in its libraries get a Watch button in Home Media and play here, from your own server.', key: 'In Jellyfin: Dashboard → API Keys → New API Key.' },
}
const SERVICES: ServerName[] = ['sonarr', 'radarr', 'jellyfin']

type Tested = Awaited<ReturnType<ElectronAPI['server']['test']>>
type Options = Extract<Awaited<ReturnType<ElectronAPI['server']['options']>>, { ok: true }>
/** unset = nothing saved · checking · ok / error = the last test. */
type Live = { state: 'unset' } | { state: 'checking' } | { state: 'done'; result: Tested }

const DOT = { ok: 'bg-status-completed', error: 'bg-status-dropped', checking: 'bg-status-onhold', unset: 'bg-text-3' }
const dotOf = (l: Live | undefined) => !l || l.state === 'unset' ? 'unset' : l.state === 'checking' ? 'checking' : l.result.ok ? 'ok' : 'error'
const DOT_TEXT = { ok: 'connected', error: 'not answering', checking: 'checking…', unset: 'not set' }

function Box({ name, note, dot }: { name: string; note: string; dot?: keyof typeof DOT }) {
  return (
    <div className="min-w-[5.5rem] max-w-[11rem] flex-1 rounded-card border border-border bg-bg-1 px-2.5 py-2">
      <p className="flex items-center gap-1.5 text-sm font-semibold text-text-1">
        {dot && <span title={DOT_TEXT[dot]} className={`h-2 w-2 shrink-0 rounded-full ${DOT[dot]}`} />}{name}
      </p>
      <p className="text-[11px] leading-snug text-text-3">{note}{dot ? ` · ${DOT_TEXT[dot]}` : ''}</p>
    </div>
  )
}
const Arrow = ({ label }: { label?: string }) => <span className="flex shrink-0 flex-col items-center text-[10px] leading-tight text-text-3"><span>{label}</span><span aria-hidden className="text-base text-text-2">→</span></span>

/** Settings → Home server: connect Home Media to Sonarr, Radarr and Jellyfin on your own network. */
export default function HomeServerSettings() {
  const [config, setConfig] = useState<ServerConfigView | null>(null)
  const [live, setLive] = useState<Partial<Record<ServerName, Live>>>({})
  const [tmdb, setTmdb] = useState(false)

  const check = useCallback(async (service: ServerName) => {
    setLive(l => ({ ...l, [service]: { state: 'checking' } }))
    const result = await window.api.server.test(service).catch((): Tested => ({ ok: false, reason: 'unreachable', message: 'Could not ask the server' }))
    setLive(l => ({ ...l, [service]: { state: 'done', result } }))
  }, [])

  // Nothing is contacted until a service has been saved; opening this tab tests the saved ones.
  useEffect(() => {
    tmdbHasKey().then(setTmdb).catch(() => {})
    window.api?.server.config().then(c => {
      setConfig(c)
      for (const s of SERVICES) if (c[s]) check(s); else setLive(l => ({ ...l, [s]: { state: 'unset' } }))
    }).catch(() => {})
  }, [check])

  const changed = (c: ServerConfigView, service: ServerName) => {
    setConfig(c); serverConfigChanged()
    if (c[service]) check(service); else setLive(l => ({ ...l, [service]: { state: 'unset' } }))
  }
  const jf = live.jellyfin?.state === 'done' && live.jellyfin.result.ok ? live.jellyfin.result.jellyfin : undefined

  return (
    <div className="space-y-6">
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-1">Home server</h2>
        <p className="text-sm text-text-3">
          If you run Sonarr, Radarr and Jellyfin on a computer at home, Home Media can show what is on it and ask it for new titles.
          Nothing is contacted until you save an address here. Which download app is used and where it searches is set up on the server, not in Home Media.
        </p>
        <p className="text-sm text-text-3">
          + My List asks the server for a title; ✓ Seen takes it off My List and stops its downloads (files stay); ↻ Rewatch
          (My List → Watched) asks for it again if the file is gone.
        </p>
        {/* The boxes share the row's width (their notes wrap inside them) and the row wraps when it gets too narrow: no sideways scrolling. */}
        <div className="space-y-2 rounded-card border border-border bg-bg-0 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Box name="Home Media" note="your lists" />
            <Arrow label="information" />
            <Box name="AniList" note="anime details" />
            <Box name="TMDB" note="movie and TV details" dot={tmdb ? 'ok' : 'unset'} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Box name="Home Media" note="your lists" />
            <Arrow label="requests" />
            <div className="flex min-w-[5.5rem] max-w-[11rem] flex-1 flex-col gap-2">
              <Box name="Sonarr" note="TV and anime" dot={dotOf(live.sonarr)} />
              <Box name="Radarr" note="movies" dot={dotOf(live.radarr)} />
            </div>
            <Arrow />
            <Box name="Download app" note="on the server" />
            <Arrow />
            <Box name="Files" note="on the server" />
            <Arrow />
            <Box name="Jellyfin" note="playback" dot={dotOf(live.jellyfin)} />
          </div>
          <p className="text-xs text-text-3">
            Titles that are in Jellyfin play inside Home Media, with your progress kept in both.
            {jf && <> Jellyfin has {jf.counts.movies} movies and {jf.counts.series} shows ({jf.counts.episodes} episodes) in {jf.libraries.length} {jf.libraries.length === 1 ? 'library' : 'libraries'}{jf.libraries.length ? `: ${jf.libraries.map(l => l.name).join(', ')}` : ''}.</>}
          </p>
        </div>
        {(config?.sonarr || config?.radarr) && <Link to="/server" className="inline-block text-sm text-accent hover:underline">See what is downloading →</Link>}
      </section>

      {config && SERVICES.map(s => <ServiceCard key={s} service={s} view={config[s]} live={live[s]} onChange={c => changed(c, s)} onTest={() => check(s)} />)}
      {(config?.sonarr || config?.radarr) && <Notify />}
      {config?.radarr && <Picks />}
      {(config?.sonarr || config?.radarr) && <AutoClean key={`${config.sonarr?.url}|${config.radarr?.url}`} />}
    </div>
  )
}

/** Windows notifications when something asked for is ready to watch (on by default). */
function Notify() {
  const [on, setOn] = useState<boolean | null>(null)
  useEffect(() => { window.api.server.tracked().then(t => setOn(t.notify)).catch(() => {}) }, [])
  if (on === null) return null
  return (
    <section className="space-y-2 rounded-card border border-border bg-bg-1 p-4">
      <h2 className="font-display text-base font-semibold text-text-1">Notifications</h2>
      <label className="flex items-center gap-2 text-sm text-text-1">
        <input type="checkbox" checked={on} onChange={e => window.api.server.setNotify(e.target.checked).then(setOn)} className="h-4 w-4 accent-accent" />
        Tell me when something I asked for is ready to watch
      </label>
      <p className="text-xs text-text-3">A Windows notification when a movie or episode you asked for (Get this, Get it when it's out, Picked for you) has been downloaded. Checked every few minutes while Home Media is open, and once when it starts for what arrived while it was closed.</p>
    </section>
  )
}

/** Automatic picks: off by default; how many a week and how well rated, and what was picked. */
function Picks() {
  const [s, setS] = useState<PickSettings | null>(null)
  const [log, setLog] = useState<PickLog[]>([])
  useEffect(() => {
    loadPickSettings().then(setS).catch(() => setS(PICK_DEFAULTS))
    window.api.db.getAppState(PICK_LOG).then(v => { try { setLog(checkLog(JSON.parse(v ?? '[]'))) } catch { /* none */ } }).catch(() => {})
  }, [])
  if (!s) return null
  const save = (patch: Partial<PickSettings>) => { const next = { ...s, ...patch }; setS(next); savePickSettings(next).catch(() => {}) }
  const num = (label: string, key: 'perWeek' | 'minRating' | 'minVotes', min: number, max: number, step = 1) => (
    <label className="flex items-center gap-2">{label}
      <input type="number" min={min} max={max} step={step} defaultValue={s[key]} key={`${key}${s[key]}`}
        onBlur={e => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= min && n <= max) save({ [key]: n }); else e.target.value = String(s[key]) }} className={`${input} w-20`} />
    </label>
  )
  return (
    <section className="space-y-3 rounded-card border border-border bg-bg-1 p-4">
      <h2 className="font-display text-base font-semibold text-text-1">Automatic picks</h2>
      <label className="flex items-center gap-2 text-sm text-text-1">
        <input type="checkbox" checked={s.on} onChange={e => save({ on: e.target.checked })} className="h-4 w-4 accent-accent" />
        Ask Radarr for new Tamil and English movies I am likely to enjoy
      </label>
      <p className="text-xs text-text-3">{pickRule(s)} Runs at most once a day while Home Media is open. Picks show on the Server tab as "Picked for you", where Not interested removes one and it is never picked again.</p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-text-2">
        {num('Most picks a week', 'perWeek', 1, 10)}
        {num('Lowest TMDB rating', 'minRating', 0, 9, 0.5)}
        {num('Fewest votes', 'minVotes', 0, 100000, 10)}
      </div>
      {log.length > 0 && <p className="text-xs text-text-3">Picked lately: {log.slice(0, 6).map(p => p.title).join(', ')}</p>}
    </section>
  )
}

const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString() }
/** Removing watched titles from the server by itself. Off unless switched on here; what it would remove is shown either way. */
export function AutoClean() {
  const [view, setView] = useState<ServerCleanView | null>(null)
  const [days, setDays] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false) // switching it on asks first, with what it would remove
  const cancel = useRef<HTMLButtonElement>(null)
  const shown = (v: ServerCleanView) => { setView(v); setDays(String(v.settings.days)); setError(null) }
  useEffect(() => { window.api.server.clean().then(shown).catch(() => setError('Could not read the clean-up settings — nothing was changed.')) }, [])
  useEffect(() => { if (confirming) cancel.current?.focus() }, [confirming])
  if (!view) return error ? <p role="alert" className="text-xs text-status-dropped">{error}</p> : null
  const s = view.settings
  const save = (patch: Partial<ServerCleanSettings>) => window.api.server.setClean({ ...s, ...patch }).then(v => { shown(v); setConfirming(false) })
    .catch(() => setError('Could not save that — the setting is as it was before.'))
  return (
    <section className="space-y-3 rounded-card border border-border bg-bg-1 p-4">
      <div>
        <h2 className="font-display text-base font-semibold text-text-1">Disk space</h2>
        <p className="text-xs text-text-3">
          How big the files are (quality, size limits) is set in Sonarr / Radarr. Home Media can make room by deleting what you have finished watching — from the server only, never from your list.
        </p>
      </div>
      <label className="flex items-center gap-2 text-sm text-text-1">
        <input type="checkbox" checked={s.on} onChange={e => { if (e.target.checked) setConfirming(true); else save({ on: false }) }} className="h-4 w-4 accent-accent" />
        Remove watched titles from the server automatically
      </label>
      {error && <p role="alert" className="text-xs text-status-dropped">{error}</p>}
      {view.paused && !confirming && <p role="status" className="text-xs font-semibold text-status-onhold">Paused: your server changed since this was switched on — turn it on again to continue. Nothing is removed until then.</p>}
      {s.on && view.nextRun && <p className="text-xs text-text-3">Nothing is removed before {new Date(view.nextRun).toLocaleString()}.</p>}
      {confirming && (
        <div role="alertdialog" aria-label="Turn on automatic removal?" className="space-y-2 rounded-card border border-status-dropped p-3 text-xs">
          <p className="font-semibold text-text-1">Turn on automatic removal? Home Media will delete files from your server for good, without asking each time.</p>
          <p className="text-text-2">The first removal is at least 24 hours from now. As things are, it would then remove:</p>
          {view.preview.length
            ? <ul className="space-y-0.5 text-text-1">{view.preview.map((p, i) => <li key={i}>{p.title} — {p.what}{p.size ? `, ${fmtBytes(p.size)}` : ''}</li>)}</ul>
            : <p className="text-text-3">Nothing right now.</p>}
          {view.more > 0 && <p className="text-text-3">…and {view.more} more on later days.</p>}
          <div className="flex gap-2">
            <button ref={cancel} onClick={() => setConfirming(false)} className="rounded-card border border-border px-3 py-1.5 text-text-2 hover:text-text-1">Cancel</button>
            <button onClick={() => save({ on: true })} className="rounded-card border border-status-dropped px-3 py-1.5 font-semibold text-status-dropped hover:bg-status-dropped hover:text-white">Turn on</button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-text-2">
        <label className="flex items-center gap-2">after
          <input type="number" min={1} max={3650} value={days} onChange={e => setDays(e.target.value)}
            onBlur={() => { const n = Math.round(Number(days)); if (n >= 1 && n <= 3650) save({ days: n }); else setDays(String(s.days)) }} className={`${input} w-20`} />
          days
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={s.keepScored} onChange={e => save({ keepScored: e.target.checked })} className="h-4 w-4 accent-accent" />
          Keep titles I scored {view.keepScore} or higher
        </label>
      </div>
      <p className="text-xs text-text-3">
        Removed: a movie you completed, and a season your progress is past and of which you watched every episode, once the last watch is that many days old. Never: a title you are watching again,
        the latest season of a show that has not ended, anything still downloading, anything Home Media is not sure it matched, and never more than {view.batch} per day. The files are deleted for good;
        you are told what was removed. It pauses when a server address changes, and waits a day after a backup is restored.
      </p>
      <div className="space-y-1 border-t border-border pt-3 text-xs">
        <p className="font-semibold text-text-2">{s.on ? 'Next to be removed:' : 'Would remove now:'}</p>
        {view.preview.length
          ? <ul className="space-y-0.5 text-text-2">{view.preview.map((p, i) => <li key={i}>{p.title} — {p.what}{p.size ? `, ${fmtBytes(p.size)}` : ''} <span className="text-text-3">(last watched {when(p.watchedAt)})</span></li>)}</ul>
          : <p className="text-text-3">Nothing.</p>}
        {view.more > 0 && <p className="text-text-3">…and {view.more} more on later days.</p>}
      </div>
      {view.log.length > 0 && (
        <div className="space-y-1 border-t border-border pt-3 text-xs">
          <p className="font-semibold text-text-2">Removed so far (last {view.log.length}):</p>
          <ul className="max-h-40 space-y-0.5 overflow-y-auto text-text-2">
            {view.log.map((l, i) => <li key={i}><span className="font-mono text-text-3">{when(l.at)}</span> {l.title} — {l.what}{l.size ? `, ${fmtBytes(l.size)}` : ''}</li>)}
          </ul>
        </div>
      )}
    </section>
  )
}

type Users = Awaited<ReturnType<ElectronAPI['play']['users']>>
/** Jellyfin: who is watching (an API key belongs to no user, and resume positions are kept per user), and whether playback is ready. */
function WatchAs({ view, onChange }: { view: ServerServiceView; onChange: (c: ServerConfigView) => void }) {
  const [users, setUsers] = useState<Users | null>(null)
  useEffect(() => {
    let on = true
    setUsers(null)
    window.api.play.users().then(u => { if (on) setUsers(u) }, () => { if (on) setUsers({ ok: false, reason: 'error', message: 'Could not ask Jellyfin for its users' }) })
    return () => { on = false }
  }, [view.url, view.user])
  const who = users?.ok ? users.users.find(u => u.id === users.user) : undefined
  const [caps, setCaps] = useState<PlayCaps | null>(null)
  useEffect(() => { playCaps().then(setCaps) }, [])
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <label className="block max-w-xs text-xs text-text-3">Watch as
        <select value={users?.ok ? users.user ?? '' : ''} disabled={!users?.ok}
          onChange={async e => { if (e.target.value) onChange(await window.api.play.setUser(e.target.value)) }} className={`${input} mt-1 disabled:opacity-60`}>
          <option value="">Choose…</option>
          {users?.ok && users.users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </label>
      {!users ? <p className="text-xs text-text-3" role="status">Asking Jellyfin for its users…</p>
        : !users.ok ? <p className="text-xs text-status-dropped" role="alert">{users.message}</p>
        : <p className="flex items-center gap-1.5 text-xs text-text-2" role="status">
            <span className={`h-2 w-2 shrink-0 rounded-full ${who ? DOT.ok : DOT.checking}`} />
            {who ? `Playback is ready — watching as ${who.name}. Progress is also saved to this Jellyfin user.` : users.users.length ? 'Choose who to watch as: playback starts working once a user is picked.' : 'Jellyfin lists no users.'}
          </p>}
      {caps && (
        <p className="text-xs text-text-3">
          This PC plays: <span className="text-text-2">{capsText(caps)}</span>. Anything else has its picture converted by the server while you watch, which a slow server cannot keep up with.
          {!caps.hevc ? ' HEVC (x265) does not play here: prefer H.264 (x264) releases — a quality profile in Sonarr / Radarr can require them.' : !caps.hevc10 ? ' 10-bit HEVC does not play here: prefer 8-bit or H.264 (x264) releases.' : ''}
        </p>
      )}
    </div>
  )
}

const input = 'w-full rounded-card border border-border bg-bg-0 px-3 py-2 text-sm text-text-1 placeholder:text-text-3 focus:border-accent focus:outline-none'

function ServiceCard({ service, view, live, onChange, onTest }: {
  service: ServerName; view: ServerServiceView | null; live: Live | undefined; onChange: (c: ServerConfigView) => void; onTest: () => void
}) {
  const info = INFO[service]
  const [url, setUrl] = useState(view?.url ?? '')
  const [key, setKey] = useState('')
  const [outside, setOutside] = useState(view?.outside ?? false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [options, setOptions] = useState<Options | null>(null)
  const [optionsError, setOptionsError] = useState<string | null>(null)
  const connected = live?.state === 'done' && live.result.ok
  // "Test connection" asks the saved address, not what is typed: with unsaved changes it would mislead.
  const unsaved = !!view && (url.trim().replace(/\/+$/, '') !== view.url || !!key || outside !== view.outside)

  const save = async (remove = false) => {
    setBusy(true); setMessage(null)
    try {
      const r = await window.api.server.save(service, remove ? { url: '' } : { url, key, outside })
      setMessage({ ok: r.ok, text: r.message })
      setKey('')
      if (remove) { setUrl(''); setOutside(false); setOptions(null) } else if (r.config[service]) setUrl(r.config[service]!.url)
      onChange(r.config)
    } catch { setMessage({ ok: false, text: 'Could not save' }) } finally { setBusy(false) }
  }

  // Root folders and quality profiles come from the server itself, once it answers.
  useEffect(() => {
    setOptions(null); setOptionsError(null)
    if (!connected || service === 'jellyfin') return
    let on = true
    window.api.server.options(service).then(o => { if (on) { if (o.ok) setOptions(o); else setOptionsError(o.message) } })
      .catch(() => { if (on) setOptionsError(`Could not ask ${info.name} for its folders and quality profiles`) })
    return () => { on = false }
  }, [connected, service, view?.url]) // eslint-disable-line react-hooks/exhaustive-deps

  const pick = async (patch: Partial<Pick<ServerServiceView, 'root' | 'rootAnime' | 'rootTamil' | 'profile'>>) => {
    if (service === 'jellyfin' || !view) return
    const next = { root: view.root, rootAnime: view.rootAnime, rootTamil: view.rootTamil, profile: view.profile, ...patch }
    try { onChange(await window.api.server.setOptions(service, { ...next, profileName: options?.profiles.find(p => p.id === next.profile)?.name })) }
    catch { setMessage({ ok: false, text: 'Could not save that choice' }) }
  }
  const folder = (label: string, field: 'root' | 'rootAnime' | 'rootTamil', empty = 'Choose…') => (
    <label className="block text-xs text-text-3">{label}
      <select value={view?.[field] ?? ''} disabled={!options} onChange={e => pick({ [field]: e.target.value || undefined })} className={`${input} mt-1 disabled:opacity-60`}>
        <option value="">{empty}</option>
        {/* A saved folder the server no longer lists stays visible, so it is not silently replaced; while the lists load it is shown as it is. */}
        {view?.[field] && !options?.roots.some(r => r.path === view[field]) && <option value={view[field]}>{view[field]}{options ? ' (not listed by the server)' : ''}</option>}
        {options?.roots.map(r => <option key={r.path} value={r.path}>{r.path}{r.accessible ? '' : ' (not accessible)'}</option>)}
      </select>
    </label>
  )

  const status = !view ? null
    : !live || live.state === 'unset' ? null
    : live.state === 'checking' ? { ok: true, text: 'Checking…' }
    : live.result.ok ? { ok: true, text: `Connected — ${live.result.name} ${live.result.version}` }
    : { ok: false, text: live.result.message }

  return (
    <section className="space-y-3 rounded-card border border-border bg-bg-1 p-4">
      <div>
        <h2 className="font-display text-base font-semibold text-text-1">{info.name}</h2>
        <p className="text-xs text-text-3">{info.does}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-text-3">Address
          <input value={url} onChange={e => setUrl(e.target.value)} placeholder={info.example} spellCheck={false} className={`${input} mt-1 font-mono`} />
        </label>
        <label className="block text-xs text-text-3">API key
          <input type="password" value={key} onChange={e => setKey(e.target.value)} autoComplete="off" spellCheck={false}
            placeholder={view?.hasKey ? 'Saved — leave empty to keep it' : 'Paste the key'} className={`${input} mt-1 font-mono`} />
        </label>
      </div>
      <p className="text-xs text-text-3">{info.key} The key is stored encrypted on this computer and is only ever sent to the address above.</p>
      <label className="flex items-center gap-2 text-xs text-text-2">
        <input type="checkbox" checked={outside} onChange={e => setOutside(e.target.checked)} className="h-4 w-4 accent-accent" />
        This server is outside my home network
        <span className="text-text-3">(otherwise only home-network addresses are accepted; an outside address must be https)</span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <button onClick={() => save()} disabled={busy || !url.trim()} className="rounded-card bg-accent px-4 py-2 text-sm font-medium text-white hover:bg-accent-hover disabled:opacity-50">{busy ? 'Saving…' : 'Save and test'}</button>
        {view && <button onClick={onTest} disabled={busy || unsaved || live?.state === 'checking'} title={unsaved ? 'Save first: this tests the saved address' : undefined} className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-2 disabled:opacity-50">Test connection</button>}
        {view && <button onClick={() => save(true)} disabled={busy} className="rounded-card border border-border px-4 py-2 text-sm text-text-3 hover:text-status-dropped disabled:opacity-50">Remove</button>}
      </div>
      {unsaved && <p className="text-xs text-status-onhold">Not saved yet — the status below is for the saved address. “Save and test” to use what you typed.</p>}
      {(message && !message.ok ? message : status) && (() => { const m = message && !message.ok ? message : status!; return (
        <p className={`flex items-center gap-1.5 text-xs ${m.ok ? 'text-text-2' : 'text-status-dropped'}`}>
          <span className={`h-2 w-2 shrink-0 rounded-full ${m.ok ? DOT[dotOf(live)] : DOT.error}`} />{m.text}
        </p>
      ) })()}

      {service !== 'jellyfin' && connected && view && (
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs text-text-3">Where titles you request from Home Media go:</p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {folder(service === 'sonarr' ? 'Folder for TV shows' : 'Folder for movies', 'root')}
            {service === 'sonarr' && folder('Folder for anime', 'rootAnime')}
            {folder(service === 'sonarr' ? 'Folder for Tamil TV' : 'Folder for Tamil movies', 'rootTamil', 'Same as the normal folder')}
            <label className="block text-xs text-text-3">Quality
              <select value={view.profile ?? ''} disabled={!options} onChange={e => pick({ profile: Number(e.target.value) || undefined })} className={`${input} mt-1 disabled:opacity-60`}>
                <option value="">Choose…</option>
                {view.profile && !options?.profiles.some(p => p.id === view.profile) && <option value={view.profile}>{view.profileName ?? `Profile ${view.profile}`}{options ? ' (not listed by the server)' : ''}</option>}
                {options?.profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          </div>
          <p className="text-xs text-text-3">
            Tamil {service === 'sonarr' ? 'shows' : 'movies'} (original language Tamil) go to the Tamil folder when one is picked.{' '}
            {service === 'radarr'
              ? <>In Radarr, set the quality profile's language to <span className="text-text-2">Original</span> or <span className="text-text-2">Any</span>, or Tamil releases are turned down.</>
              : <>Sonarr takes any language unless a custom format of yours scores other languages down.</>}
          </p>
          {/* The room left on each folder's disk: a request never waits for it, it only warns. */}
          {options && options.roots.length > 0 && (
            <ul className="space-y-0.5 text-xs">
              {options.roots.map(r => (
                <li key={r.path} className={r.low ? 'font-semibold text-status-onhold' : 'text-text-3'}>
                  <span className="font-mono">{r.path}</span> — {spaceText(r)}{r.low ? ' — running out of room' : ''}
                </li>
              ))}
            </ul>
          )}
          {!options && !optionsError && <p className="text-xs text-text-3" role="status">Asking {info.name} for its folders and quality profiles…</p>}
          {optionsError && <p className="text-xs text-status-dropped" role="alert">{optionsError}</p>}
          {options && !options.roots.length && <p className="text-xs text-status-onhold">{info.name} has no root folder yet — add one in {info.name} (Settings → Media Management) first.</p>}
        </div>
      )}
      {service === 'jellyfin' && live?.state === 'done' && live.result.ok && live.result.jellyfin && (
        <p className="border-t border-border pt-3 text-xs text-text-3">
          Libraries: {live.result.jellyfin.libraries.length ? live.result.jellyfin.libraries.map(l => `${l.name}${l.type ? ` (${l.type})` : ''}`).join(', ') : 'none yet'}
        </p>
      )}
      {service === 'jellyfin' && connected && view && <WatchAs view={view} onChange={onChange} />}
    </section>
  )
}

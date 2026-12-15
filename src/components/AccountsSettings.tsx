import { useEffect, useState } from 'react'
import { useToast } from '@/hooks/useToast'
import { useLibrary } from '@/hooks/useLibrary'
import { enrichBareEntries } from '@/lib/sync'
import { tmdbKeyChanged } from '@/lib/media'
import type { AccountsStatus, AccountView, PullPreview } from '@/types'

const INFO = {
  anilist: {
    name: 'AniList',
    devUrl: 'https://anilist.co/settings/developer',
    steps: (redirect: string) => [
      'Open AniList → Settings → Developer, and click "Create New Client".',
      'Name it "Home Media" and set the Redirect URL to exactly:',
      redirect,
      'Save, then copy the Client ID (a number) and paste it below.',
    ],
  },
  mal: {
    name: 'MyAnimeList',
    devUrl: 'https://myanimelist.net/apiconfig',
    steps: (redirect: string) => [
      'Open MyAnimeList → Account Settings → API, and click "Create ID".',
      'App Type: "other". App Redirect URL must be exactly:',
      redirect,
      'Fill in the remaining required fields, submit, then copy the Client ID and paste it below.',
    ],
  },
} as const

const ago = (t: number | null) => {
  if (!t) return 'never'
  const s = Math.round((Date.now() - t) / 1000)
  return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`
}

function AccountCard({ service, view, redirect, onChange }: {
  service: 'anilist' | 'mal'; view: AccountView | null; redirect: string; onChange: (s: AccountsStatus) => void
}) {
  const { toast } = useToast()
  const info = INFO[service]
  const [clientId, setClientId] = useState(view?.clientId ?? '')
  const [busy, setBusy] = useState(false)
  const [help, setHelp] = useState(!view?.clientId)
  useEffect(() => { setClientId(view?.clientId ?? '') }, [view?.clientId])
  // ponytail: manual pull with preview; add scheduled pull once proven on a real account.
  const { refresh } = useLibrary()
  const [preview, setPreview] = useState<PullPreview | null>(null)
  const [pull, setPull] = useState<'checking' | 'applying' | null>(null)
  // A preview belongs to the account it was made for: gone on disconnect / another sign-in.
  useEffect(() => { setPreview(null) }, [view?.connected, view?.user])
  const check = async () => {
    setPull('checking')
    try {
      const r = await window.api.accounts.pullPreview(service)
      if (!r.ok) toast(r.message)
      else if (!r.updates && !r.additions && !r.pushes && !r.links && !r.notes.length) toast(`Nothing to change — ${r.unchanged} shows already match ${info.name}`)
      else setPreview(r)
    } catch (e: any) { toast(`Check failed: ${e?.message ?? e}`) } finally { setPull(null) }
  }
  const apply = async () => {
    setPull('applying')
    try {
      const r = await window.api.accounts.pullApply(service)
      if (!r.ok) { toast(r.message); return }
      setPreview(null)
      onChange(r.status)
      toast(`${info.name}: ${r.applied.updated} updated, ${r.applied.added} added${r.applied.failed ? `, ${r.applied.failed} could not be written` : ''}`
        + (r.sending ? ` — now sending ${r.sending} to ${info.name} in the background` : ''))
      if (r.applied.saveError) toast(`Applied, but the database file could not be written yet (${r.applied.saveError})`)
      await refresh() // straight away: the pages must not keep showing (and editing on top of) the old values
      // Shows that were only on the site arrive as title + ids; fetch covers and details like an import does.
      if (r.applied.added) enrichBareEntries().then(n => { if (n) refresh() }).catch(() => {})
    } catch (e: any) { toast(`Apply failed: ${e?.message ?? e}`) } finally { setPull(null) }
  }

  const connect = async () => {
    setBusy(true)
    try {
      onChange(await window.api.accounts.setClientId(service, clientId))
      const r = await window.api.accounts.login(service)
      toast(r.message)
      onChange(await window.api.accounts.status())
    } finally { setBusy(false) }
  }

  return (
    <section className="space-y-3 rounded-card border border-border bg-bg-1 p-4">
      <div className="flex items-center gap-3">
        <h2 className="font-display text-base font-semibold text-text-1">{info.name}</h2>
        {view?.connected
          ? <span className="rounded bg-status-completed/15 px-2 py-0.5 text-[11px] font-bold text-status-completed">Connected{view.user ? ` as ${view.user}` : ''}</span>
          : <span className="rounded bg-bg-2 px-2 py-0.5 text-[11px] font-bold text-text-3">Not connected</span>}
        <div className="flex-1" />
        {view?.connected && (
          <button disabled={busy} onClick={async () => onChange(await window.api.accounts.logout(service))}
            className="rounded-[4px] border border-border px-3 py-1 text-xs text-text-3 hover:text-status-dropped">Disconnect</button>
        )}
      </div>

      {view?.connected ? (
        <>
          <p className="text-xs text-text-3">
            Changes you make in Home Media (status, progress, score, dates) are sent to {info.name} automatically. Changes you make
            on {info.name} come in only when you check for them below. Last sync: {ago(view.lastSync)}
            {view.lastError && <span className="text-status-dropped"> · last error: {view.lastError}</span>}
          </p>
          {!preview ? (
            <button disabled={!!pull} onClick={check}
              className="rounded-[4px] border border-border px-4 py-1.5 text-sm font-semibold text-text-2 hover:bg-bg-2 disabled:opacity-50">
              {pull === 'checking' ? `Reading your ${info.name} list…` : `Check for changes from ${info.name}`}
            </button>
          ) : (
            <div className="space-y-2 rounded-card border border-border bg-bg-0 p-3">
              <p className="text-sm text-text-1">
                <b>{preview.updates}</b> would update here · <b>{preview.additions}</b> new {preview.additions === 1 ? 'show' : 'shows'} ·{' '}
                <b>{preview.pushes}</b> would be sent to {info.name}
                <span className="text-text-3"> · {preview.unchanged} already match{preview.links ? ` · ${preview.links} get a missing AniList / MyAnimeList id saved` : ''}</span>
                {preview.siteAhead > 0 && <span className="text-status-onhold"> · {preview.siteAhead} of the updates: {info.name} was ahead although Home Media's copy is newer</span>}
              </p>
              {preview.notes.length > 0 && (
                <ul className="list-disc space-y-0.5 pl-5 text-xs text-status-onhold">{preview.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              )}
              {preview.changes.length > 0 && (
                <ul className="max-h-64 space-y-0.5 overflow-y-auto text-xs text-text-2">
                  {preview.changes.map((c, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="w-16 shrink-0 font-bold text-text-3">{c.where === 'here' ? 'Here' : c.where === 'new' ? 'Add' : 'Send'}</span>
                      <span className="min-w-0 flex-1 truncate text-text-1">{c.title}</span>
                      <span className="shrink-0">{c.where === 'new' ? c.to : `${c.field}: ${c.from} → ${c.to}`}</span>
                    </li>
                  ))}
                  {preview.more > 0 && <li className="text-text-3">…and {preview.more} more</li>}
                </ul>
              )}
              <p className="text-xs text-text-3">
                Applying reads your {info.name} list again, backs up Home Media's database, then makes these changes
                {preview.pushes > 0 && ` (sending continues in the background, about a second per show)`}. Nothing is ever removed from your list.
              </p>
              <div className="flex gap-2">
                <button disabled={!!pull} onClick={apply}
                  className="rounded-[4px] bg-accent px-4 py-1.5 text-sm font-bold text-white hover:bg-accent-hover disabled:opacity-50">
                  {pull === 'applying' ? 'Applying…' : 'Apply'}
                </button>
                <button disabled={!!pull} onClick={() => setPreview(null)}
                  className="rounded-[4px] border border-border px-4 py-1.5 text-sm text-text-2 hover:bg-bg-2 disabled:opacity-50">Cancel</button>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          <button onClick={() => setHelp(h => !h)} className="text-xs text-accent hover:underline">
            {help ? 'Hide setup steps' : 'How do I get a client ID?'} (one-time, ~1 minute)
          </button>
          {help && (
            <ol className="list-decimal space-y-1 pl-5 text-xs text-text-2">
              {/* The redirect address goes inside the step before it (its own <li> would take a number: 1, 2, 4). */}
              {info.steps(redirect).map((t, i, all) => t === redirect ? null : (
                <li key={i}>{i === 0 ? <>{t} <a href={info.devUrl} target="_blank" rel="noopener noreferrer" className="text-accent underline">Open {info.name}</a></> : t}
                  {all[i + 1] === redirect && (
                    <code className="mt-1 block w-fit select-all rounded bg-bg-0 px-2 py-1 font-mono text-[11px] text-text-1">{redirect}</code>
                  )}
                </li>
              ))}
            </ol>
          )}
          <div className="flex gap-2">
            <input value={clientId} onChange={e => setClientId(e.target.value)} placeholder="Client ID"
              className="flex-1 rounded-card border border-border bg-bg-0 px-3 py-1.5 text-sm text-text-1 outline-none placeholder:text-text-3/50 focus:border-accent" />
            <button disabled={busy || !clientId.trim()} onClick={connect}
              className="rounded-[4px] bg-accent px-4 py-1.5 text-sm font-bold text-white hover:bg-accent-hover disabled:opacity-50">
              {busy ? 'Waiting for sign-in…' : `Connect ${info.name}`}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

/** TMDB API key: turns on movies and TV shows. The key is kept by the main process (encrypted); this field never shows a saved one. */
function TmdbCard() {
  const { toast } = useToast()
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { window.api?.tmdb.status().then(s => setHasKey(s.hasKey)).catch(() => {}) }, [])
  if (hasKey === null) return null
  const save = async (value: string) => {
    setBusy(true)
    try {
      const r = await window.api.tmdb.setKey(value)
      setHasKey(r.hasKey)
      tmdbKeyChanged() // search asks again whether a key is set
      if (r.ok) setKey('')
      toast(r.message)
    } catch { toast('Could not save the TMDB key') } finally { setBusy(false) }
  }
  return (
    <section id="tmdb" className="space-y-3 rounded-card border border-border bg-bg-1 p-4">
      <div className="flex items-center gap-3">
        <h2 className="font-display text-base font-semibold text-text-1">Movies &amp; TV shows (TMDB)</h2>
        {hasKey
          ? <span className="rounded bg-status-completed/15 px-2 py-0.5 text-[11px] font-bold text-status-completed">Key saved</span>
          : <span className="rounded bg-bg-2 px-2 py-0.5 text-[11px] font-bold text-text-3">Not set up</span>}
        <div className="flex-1" />
        {hasKey && (
          <button disabled={busy} onClick={() => save('')}
            className="rounded-[4px] border border-border px-3 py-1 text-xs text-text-3 hover:text-status-dropped">Remove key</button>
        )}
      </div>
      <p className="text-xs text-text-3">
        Details for movies and TV shows come from The Movie Database (TMDB) with your own free API key. Anime keeps using AniList and needs no key.
        Titles already in your list stay there if you remove the key; they just stop updating.
      </p>
      {!hasKey && (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-xs text-text-2">
            <li>Create a free account at themoviedb.org and open Settings → API. <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer" className="text-accent underline">Open TMDB</a></li>
            <li>Request an API key (type: Developer, personal use) and accept the terms.</li>
            <li>Copy the "API Key" (or the longer "API Read Access Token") and paste it below.</li>
          </ol>
          <div className="flex gap-2">
            <input value={key} onChange={e => setKey(e.target.value)} placeholder="TMDB API key" type="password" autoComplete="off" spellCheck={false}
              className="flex-1 rounded-card border border-border bg-bg-0 px-3 py-1.5 text-sm text-text-1 outline-none placeholder:text-text-3/50 focus:border-accent" />
            <button disabled={busy || !key.trim()} onClick={() => save(key)}
              className="rounded-[4px] bg-accent px-4 py-1.5 text-sm font-bold text-white hover:bg-accent-hover disabled:opacity-50">
              {busy ? 'Checking…' : 'Save key'}
            </button>
          </div>
        </>
      )}
    </section>
  )
}

export default function AccountsSettings() {
  const { toast } = useToast()
  const [st, setSt] = useState<AccountsStatus | null>(null)
  const [syncing, setSyncing] = useState(false)
  useEffect(() => { window.api?.accounts.status().then(setSt).catch(() => {}) }, [])
  // The shows a pull had to send have all been tried.
  // ponytail: heard only while this tab is open; elsewhere the result shows up here as "last error" next time. Move the
  // listener to the app shell if people leave Settings mid-send.
  useEffect(() => window.api?.accounts.onPushDone(r => {
    toast(`${INFO[r.service].name}: sent ${r.sent}${r.failed ? `, ${r.failed} failed (see "last error")` : ''}`)
    window.api.accounts.status().then(setSt).catch(() => {})
  }), [toast])
  if (!st) return null
  const any = st.anilist?.connected || st.mal?.connected
  return (
    <div className="space-y-4">
      <p className="text-sm text-text-3">
        Connect your accounts and Home Media keeps them up to date: every episode you watch, status change, rating and finish date is
        sent as you go. Changes made on the sites are brought in when you ask, after showing you what would change. Sign-in happens on the official AniList / MyAnimeList page; your login token is stored encrypted on this PC.
      </p>
      {/* TMDB first: movies and TV need it; the anime accounts are optional. */}
      <TmdbCard />
      <AccountCard service="anilist" view={st.anilist} redirect={st.anilistRedirect} onChange={setSt} />
      <AccountCard service="mal" view={st.mal} redirect={st.malRedirect} onChange={setSt} />
      {any && (
        <div className="flex items-center gap-3">
          <button disabled={syncing} onClick={async () => {
            setSyncing(true)
            try { const r = await window.api.accounts.syncAll(); setSt(r); toast(r.message ?? `Synced ${r.pushed} shows`) } finally { setSyncing(false) }
          }} className="rounded-[4px] border border-border px-4 py-2 text-sm font-semibold text-text-2 hover:bg-bg-1 disabled:opacity-50">
            {syncing ? 'Syncing whole library…' : 'Sync whole library now'}
          </button>
          <span className="text-xs text-text-3">Pushes every show in your lists (takes about a second per show).</span>
        </div>
      )}
    </div>
  )
}

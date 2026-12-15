import { useState, useEffect } from 'react'
import { setTrailersOn, trailersOn } from '@/components/CardPreview'
import ProfileSettings from '@/components/ProfileSettings'
import { useSearchParams } from 'react-router-dom'
import { useToast } from '@/hooks/useToast'
import { parseMALExport, type MALImportResult } from '@/lib/mal-import'
import { enrichBareEntries } from '@/lib/sync'
import { getUserAnimeList, mapAniListToAnime } from '@/lib/anilist'
import type { MyStatus } from '@/types'
import SourcesSettings from '@/components/SourcesSettings'
import AccountsSettings from '@/components/AccountsSettings'
import HomeServerSettings from '@/components/HomeServerSettings'
import { exportBackup } from '@/lib/palette'
import { useUpdate } from '@/hooks/useUpdate'
import { isAnime } from '@/lib/media'
import { DEFAULT_TRACK_PREFS, TRACK_PREFS_KEY, parseTrackPrefs, type TrackPrefs } from '@/lib/tracks'
import { setTvMode, setTvStart, tvMode, tvStart } from '@/lib/tv'

const STATUS_LABELS: Record<MyStatus, string> = {
  watching: 'Watching',
  completed: 'Completed',
  plan_to_watch: 'Plan to Watch',
  on_hold: 'On Hold',
  dropped: 'Dropped',
}

export default function Settings() {
  const [params, setParams] = useSearchParams()
  const tab = (['profile', 'playback', 'sources', 'accounts', 'server', 'library', 'about'].includes(params.get('tab') ?? '') ? params.get('tab') : 'profile') as SettingsTab
  const setTab = (t: SettingsTab) => setParams({ tab: t }, { replace: true })
  const { toast } = useToast()
  const [dataPath, setDataPath] = useState('')
  const [malResult, setMalResult] = useState<MALImportResult | null>(null)
  const [importing, setImporting] = useState(false)
  const [importProgress, setImportProgress] = useState(0)
  const [enriching, setEnriching] = useState(false)
  const [enrichProgress, setEnrichProgress] = useState({ done: 0, total: 0 })
  const [lastExport, setLastExport] = useState<string | null>(null)
  const [anilistUsername, setAnilistUsername] = useState('')
  const [anilistImporting, setAnilistImporting] = useState(false)
  const [streamingServices, setStreamingServices] = useState<string[]>([])

  const ALL_STREAMING_SERVICES = [
    'Crunchyroll', 'Netflix', 'Hulu', 'Amazon Prime Video', 'Disney Plus',
    'HIDIVE', 'Bilibili', 'iQIYI', // Funimation, VRV, AnimeLab, Wakanim closed (merged into Crunchyroll)
  ]

  useEffect(() => {
    if (window.api) {
      window.api.app.getDataPath().then(setDataPath).catch(() => {})
      window.api.db.getAppState('last_export').then(v => setLastExport(v)).catch(() => {})
      window.api.db.getAppState('streaming_services').then(v => {
        if (v) setStreamingServices(JSON.parse(v))
      }).catch(() => {})
    }
  }, [])

  const handleExport = () => exportBackup(toast)

  const handleExportMAL = async () => {
    if (!window.api) return
    try {
      const library = await window.api.db.getLibrary()
      const statusMap: Record<string, string> = {
        watching: 'Watching', completed: 'Completed', plan_to_watch: 'Plan to Watch',
        on_hold: 'On-Hold', dropped: 'Dropped',
      }
      // Movies and TV shows are not MAL entries.
      const entries = library.filter(e => e.mal_id && isAnime(e)).map(e => `
    <anime>
      <series_animedb_id>${e.mal_id}</series_animedb_id>
      <series_title><![CDATA[${e.title}]]></series_title>
      <series_episodes>${e.episodes_total ?? 0}</series_episodes>
      <my_watched_episodes>${e.entry.progress}</my_watched_episodes>
      <my_start_date>${e.entry.started_at ?? '0000-00-00'}</my_start_date>
      <my_finish_date>${e.entry.finished_at ?? '0000-00-00'}</my_finish_date>
      <my_score>${e.entry.my_score ?? 0}</my_score>
      <my_status>${statusMap[e.entry.my_status] ?? 'Plan to Watch'}</my_status>
      <my_times_watched>${e.entry.rewatch_count}</my_times_watched>
      <update_on_import>1</update_on_import>
    </anime>`)
      const xml = `<?xml version="1.0" encoding="UTF-8" ?>\n<myanimelist>\n  <myinfo>\n    <user_export_type>1</user_export_type>\n  </myinfo>${entries.join('')}\n</myanimelist>`
      if (!await window.api.fs.saveText('animelist_export.xml', xml)) return
      toast(`Exported ${entries.length} entries as MAL XML`)
    } catch { toast('MAL export failed') }
  }

  const handleImportBackup = async () => {
    if (!window.api) return
    try {
      const content = await window.api.fs.openText([{ name: 'JSON Files', extensions: ['json'] }])
      if (content === null) return
      const result = await window.api.db.importData(content)
      toast(result.error ? `Import failed: ${result.error}` : `Imported ${result.imported} entries${result.skipped ? ` (${result.skipped} skipped)` : ''}`)
    } catch { toast('Import failed') }
  }

  const handleMALSelect = async () => {
    if (!window.api) return
    try {
      const text = await window.api.fs.openText([{ name: 'MyAnimeList export (.xml, .xml.gz)', extensions: ['xml', 'gz'] }, { name: 'All Files', extensions: ['*'] }])
      if (text === null) return
      const result = parseMALExport(text)
      if (!result.total) { toast("No anime found in that file — pick the animelist_….xml (or .xml.gz) file MyAnimeList gave you"); return }
      setMalResult(result)
    } catch { toast('Could not read that file') }
  }

  const handleMALImport = async () => {
    if (!malResult || !window.api) return
    setImporting(true)
    let count = 0

    for (const entry of malResult.entries) {
      // Already known (e.g. re-import): keep its fetched covers/details, only update your list entry.
      const existing = await window.api.db.getAnimeByMalId(entry.malId)
      const animeId = existing?.id ?? await window.api.db.upsertAnime({
        mal_id: entry.malId,
        anilist_id: null,
        title: entry.title,
        title_en: null, title_jp: null,
        cover_url: null, banner_url: null, cover_accent: null,
        episodes_total: entry.episodes || null, airing_status: null,
        season: null, season_year: null, studio: null,
        genres: null, tags: null, synopsis: null,
        mean_score: null, format: null, source: null,
        duration: null, relations: null, external_links: null,
      })

      await window.api.db.upsertLibraryEntry({
        anime_id: animeId,
        my_status: entry.status,
        my_score: entry.score || null,
        progress: entry.progress,
        rewatch_count: entry.timesWatched,
        started_at: entry.startDate,
        finished_at: entry.finishDate,
        source: 'mal_import',
      })

      count++
      setImportProgress(Math.round((count / malResult.total) * 100))
    }

    toast(`Imported ${count} entries from MAL. Enriching with AniList data...`)
    setImporting(false)
    setMalResult(null)
    setImportProgress(0)

    // Auto-start enrichment after MAL import
    handleEnrich()
  }

  const handleAniListImport = async () => {
    if (!window.api || !anilistUsername.trim()) return
    setAnilistImporting(true)
    try {
      const list = await getUserAnimeList(anilistUsername.trim())
      let count = 0
      for (const entry of list) {
        const mapped = mapAniListToAnime(entry.media)
        const animeId = await window.api.db.upsertAnime(mapped)
        await window.api.db.upsertLibraryEntry({
          anime_id: animeId,
          my_status: entry.status as MyStatus,
          my_score: entry.score || null,
          progress: entry.progress,
          rewatch_count: entry.repeat,
          started_at: entry.startedAt,
          finished_at: entry.completedAt,
          source: 'anilist_import',
        })
        count++
      }
      toast(`Imported ${count} entries from AniList`)
    } catch (e: any) {
      toast(e?.message?.includes('User') ? 'User not found' : 'AniList import failed')
    }
    setAnilistImporting(false)
  }

  const handleEnrich = async () => {
    setEnriching(true)
    setEnrichProgress({ done: 0, total: 0 })
    try {
      const count = await enrichBareEntries((done, total) => setEnrichProgress({ done, total }))
      toast(count > 0 ? `Enriched ${count} entries with cover art & metadata` : 'All entries already enriched')
    } catch {
      toast('Enrichment failed')
    }
    setEnriching(false)
  }

  const tabBtn = (id: SettingsTab, label: string) => (
    <button key={id} onClick={() => setTab(id)}
      className={`relative whitespace-nowrap pb-3 text-sm font-bold transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full ${
        tab === id ? 'text-text-1 after:bg-accent' : 'text-text-3 hover:text-text-1 after:bg-transparent'}`}>{label}</button>
  )

  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <div className="space-y-4">
        <h1 className="font-display text-3xl font-black text-text-1">Settings</h1>
        <div className="flex gap-6 overflow-x-auto border-b border-border">
          {tabBtn('profile', 'Profile')}
          {tabBtn('playback', 'Playback')}
          {tabBtn('sources', 'Sources')}
          {tabBtn('accounts', 'Accounts')}
          {tabBtn('server', 'Home server')}
          {tabBtn('library', 'Library & Data')}
          {tabBtn('about', 'About')}
        </div>
      </div>

      {tab === 'profile' && <ProfileSettings />}

      {tab === 'playback' && (<>
      <TvSettings />
      <PlaybackDefaults />
      <HomePlayerPrefs />
      {/* Paid services */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-1">Streaming Services</h2>
        <p className="text-sm text-text-3">
          Toggle services you have accounts for. Episode links will prefer these; otherwise free sites are used.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {ALL_STREAMING_SERVICES.map(service => {
            const active = streamingServices.includes(service)
            return (
              <button
                key={service}
                onClick={async () => {
                  const next = active
                    ? streamingServices.filter(s => s !== service)
                    : [...streamingServices, service]
                  setStreamingServices(next)
                  await window.api?.db.setAppState('streaming_services', JSON.stringify(next))
                }}
                aria-pressed={active}
                className={`flex items-center justify-between rounded-card border px-3 py-2 text-left text-sm transition-colors ${
                  active
                    ? 'border-accent bg-accent/15 font-semibold text-text-1'
                    : 'border-border text-text-3 hover:bg-bg-1'
                }`}
              >{service}{active && <span className="text-accent" aria-hidden>✓</span>}</button>
            )
          })}
        </div>
      </section>
      </>)}

      {tab === 'sources' && <SourcesSettings />}

      {tab === 'accounts' && <AccountsSettings />}

      {tab === 'server' && <HomeServerSettings />}

      {tab === 'library' && (<>
      {/* Export */}
      <section className="space-y-2">
        <h2 className="font-display text-base font-semibold text-text-1">Export Data</h2>
        <p className="text-sm text-text-3">Export your library as a backup file.</p>
        <div className="flex gap-2 flex-wrap">
          <button
            onClick={handleExport}
            className="rounded-card bg-accent px-4 py-2 text-sm font-medium text-text-1 hover:bg-accent-hover"
          >Export JSON backup</button>
          <button
            onClick={handleExportMAL}
            className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-1"
          >Export MAL XML</button>
        </div>
        {lastExport && (
          <p className="text-xs text-text-3">
            Last exported: {new Date(lastExport).toLocaleDateString()} {new Date(lastExport).toLocaleTimeString()}
            {Date.now() - new Date(lastExport).getTime() > 7 * 24 * 60 * 60 * 1000 && (
              <span className="ml-2 text-status-onhold font-medium">It's been over a week — consider backing up!</span>
            )}
          </p>
        )}
        {!lastExport && (
          <p className="text-xs text-status-onhold">You haven't exported a backup yet. Consider doing so!</p>
        )}
      </section>

      {/* Import backup */}
      <section className="space-y-2">
        <h2 className="font-display text-base font-semibold text-text-1">Import Data</h2>
        <p className="text-sm text-text-3">Import from a Home Media (or Senpai) JSON backup. This will merge with your existing data.</p>
        <button
          onClick={handleImportBackup}
          className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-1"
        >Import from backup</button>
      </section>

      {/* MAL Import */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-1">MAL Import</h2>
        <p className="text-sm text-text-3">Import from a MyAnimeList XML export file.</p>
        <button
          onClick={handleMALSelect}
          className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-1"
        >Select MAL export file</button>

        {malResult && (
          <div className="space-y-3">
            <div className="rounded-card border border-border bg-bg-1 p-4 space-y-2">
              <p className="text-sm font-medium text-text-1">{malResult.total} entries</p>
              {(Object.entries(malResult.byStatus) as [MyStatus, number][])
                .filter(([, count]) => count > 0)
                .map(([status, count]) => (
                  <div key={status} className="flex justify-between text-xs">
                    <span className="text-text-2">{STATUS_LABELS[status]}</span>
                    <span className="text-text-3 font-mono">{count}</span>
                  </div>
                ))}
            </div>

            {importing ? (
              <div className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-bg-2">
                  <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${importProgress}%` }} />
                </div>
                <p className="text-xs text-text-3 text-center">{importProgress}%</p>
              </div>
            ) : (
              <button
                onClick={handleMALImport}
                className="rounded-card bg-accent px-4 py-2 text-sm font-medium text-text-1 hover:bg-accent-hover"
              >Import {malResult.total} entries</button>
            )}
          </div>
        )}
      </section>

      {/* AniList Import */}
      <section className="space-y-3">
        <h2 className="font-display text-base font-semibold text-text-1">AniList Import</h2>
        <p className="text-sm text-text-3">Import your anime list from AniList by username (must be a public profile).</p>
        <div className="flex gap-2">
          <input
            type="text"
            placeholder="AniList username"
            value={anilistUsername}
            onChange={e => setAnilistUsername(e.target.value)}
            className="rounded-card border border-border bg-bg-1 px-3 py-2 text-sm text-text-1 placeholder:text-text-3 w-48"
            onKeyDown={e => { if (e.key === 'Enter') handleAniListImport() }}
          />
          <button
            onClick={handleAniListImport}
            disabled={anilistImporting || !anilistUsername.trim()}
            className="rounded-card bg-accent px-4 py-2 text-sm font-medium text-text-1 hover:bg-accent-hover disabled:opacity-50"
          >{anilistImporting ? 'Importing...' : 'Import'}</button>
        </div>
      </section>

      {/* Enrich library */}
      <section className="space-y-2">
        <h2 className="font-display text-base font-semibold text-text-1">Covers &amp; Details</h2>
        <p className="text-sm text-text-3">Shows imported from a list start without cover art or details. This fetches them from AniList (it also runs automatically after an import).</p>
        {enriching ? (
          <div className="space-y-1">
            <div className="h-2 w-full overflow-hidden rounded-full bg-bg-2">
              <div className="h-full rounded-full bg-accent transition-all" style={{ width: enrichProgress.total ? `${Math.round((enrichProgress.done / enrichProgress.total) * 100)}%` : '0%' }} />
            </div>
            <p className="text-xs text-text-3 text-center">
              {enrichProgress.done} / {enrichProgress.total} entries
            </p>
          </div>
        ) : (
          <button
            onClick={handleEnrich}
            className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-1"
          >Fetch missing covers &amp; details</button>
        )}
      </section>

      {/* Data info */}
      <section className="space-y-2">
        <h2 className="font-display text-base font-semibold text-text-1">Data Info</h2>
        {dataPath && (
          <p className="text-sm text-text-3">
            Data directory: <span className="font-mono text-text-2">{dataPath}</span>
          </p>
        )}
      </section>

      </>)}

      {tab === 'about' && (<>
      <section className="space-y-1">
        <h2 className="font-display text-base font-semibold text-text-1">About</h2>
        <p className="text-sm text-text-2">Home Media - movies, TV and anime</p>
        <p className="text-xs text-text-3">A desktop app for tracking the anime, movies and TV shows you watch.</p>
        <p className="text-xs text-text-3">Anime data from AniList. Movie and TV data from TMDB. This product uses the TMDB API but is not endorsed or certified by TMDB.</p>
        {dataPath && <p className="text-xs text-text-3">Your data: <span className="font-mono text-text-2">{dataPath}</span>
          {/[\\/]senpai$/i.test(dataPath) && <span className="text-status-dropped"> — still the old Senpai folder: do not delete it.</span>}</p>}
      </section>
      <UpdatesSettings />
      </>)}
    </div>
  )
}

type SettingsTab = 'profile' | 'playback' | 'sources' | 'accounts' | 'server' | 'library' | 'about'

function UpdatesSettings() {
  const { state, check, install } = useUpdate()
  if (!state) return null
  const busy = state.status === 'checking' || state.status === 'downloading'
  const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`
  const status =
    state.status === 'checking' ? 'Checking…'
    : state.status === 'downloading' ? 'Downloading…'
    : state.status === 'error' ? state.message ?? 'Could not check for updates'
    : state.status === 'ready' ? `Home Media ${state.latest} is downloaded and ready to install`
    : state.available ? `Home Media ${state.latest} is available`
    : state.latest ? 'You have the latest version'
    : 'Not checked yet'
  return (
    <section className="space-y-3">
      <h2 className="font-display text-base font-semibold text-text-1">Updates</h2>
      <p className="text-sm text-text-2">
        Current version <span className="font-mono text-text-1">{state.current}</span>
        {state.latest && <> · latest <span className="font-mono text-text-1">{state.latest}</span></>}
      </p>
      <p className={`text-xs ${state.status === 'error' ? 'text-status-dropped' : 'text-text-3'}`}>
        {status}{state.checkedAt && !busy ? ` · checked ${new Date(state.checkedAt).toLocaleTimeString()}` : ''}
      </p>
      {state.status === 'downloading' && state.progress && (
        <div className="space-y-1">
          <div className="h-2 w-full overflow-hidden rounded-full bg-bg-2">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.round((state.progress.received / state.progress.total) * 100)}%` }} />
          </div>
          <p className="text-center text-xs text-text-3">{mb(state.progress.received)} / {mb(state.progress.total)}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button onClick={check} disabled={busy}
          className="rounded-card border border-border px-4 py-2 text-sm text-text-2 hover:bg-bg-1 disabled:opacity-50">Check now</button>
        {state.available && state.canInstall && (
          <button onClick={install} disabled={busy}
            className="rounded-card bg-accent px-4 py-2 text-sm font-medium text-text-1 hover:bg-accent-hover disabled:opacity-50">
            Get the update
          </button>
        )}
      </div>
      {state.available && (
        <p className="text-xs text-text-3">
          Opens the release page on GitHub in your browser: download the installer there and run it. It is not code-signed, so Windows may warn about it.
        </p>
      )}
      {state.available && state.notes && (
        // Release notes are shown as plain text on purpose (never rendered as HTML / Markdown).
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-card border border-border bg-bg-1 p-3 font-body text-xs text-text-2">{state.notes}</pre>
      )}
    </section>
  )
}

function PlaybackDefaults() {
  const [audio, setAudio] = useState<'sub' | 'dub'>('sub')
  const [subsOn, setSubsOn] = useState(true)
  const [autoplay, setAutoplay] = useState(true)
  const [autoSkip, setAutoSkip] = useState(false)
  const [trailers, setTrailers] = useState(trailersOn)
  useEffect(() => {
    window.api?.db.getAppState('audio_pref').then(v => setAudio(v === 'dub' ? 'dub' : 'sub')).catch(() => {})
    window.api?.db.getAppState('player_prefs').then(v => {
      try {
        const p = v ? JSON.parse(v) : {}
        if (p.subs?.on === false) setSubsOn(false)
        if (p.autoplay === false) setAutoplay(false)
        if (p.autoSkip === true) setAutoSkip(true)
        if (p.trailers === false) setTrailers(false)
      } catch { /* */ }
    }).catch(() => {})
  }, [])
  const saveSubs = async (on: boolean) => {
    setSubsOn(on)
    let prefs: any = {}
    try { prefs = JSON.parse((await window.api?.db.getAppState('player_prefs')) ?? '{}') } catch { /* */ }
    await window.api?.db.setAppState('player_prefs', JSON.stringify({ ...prefs, subs: { on, lang: prefs.subs?.lang ?? 'en' } }))
  }
  const saveFlag = async (patch: Record<string, boolean>) => {
    let prefs: any = {}
    try { prefs = JSON.parse((await window.api?.db.getAppState('player_prefs')) ?? '{}') } catch { /* */ }
    await window.api?.db.setAppState('player_prefs', JSON.stringify({ ...prefs, ...patch }))
  }
  const seg = (active: boolean) => `min-w-[3.5rem] px-4 py-1.5 text-center text-sm font-semibold ${active ? 'bg-accent text-white' : 'bg-bg-0 text-text-3 hover:text-text-1'}`
  return (
    <section className="space-y-3">
      <h2 className="font-display text-base font-semibold text-text-1">Playback</h2>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Default audio</p>
          <p className="text-xs text-text-3">Used for shows you haven't picked Sub/Dub for. Change it per show from the episode list.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(audio === 'sub')} onClick={() => { setAudio('sub'); window.api?.db.setAppState('audio_pref', 'sub') }}>Sub</button>
          <button className={seg(audio === 'dub')} onClick={() => { setAudio('dub'); window.api?.db.setAppState('audio_pref', 'dub') }}>Dub</button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Subtitles</p>
          <p className="text-xs text-text-3">Turns on English subtitles whenever a video has a subtitle track. Sub episodes usually have them built into the picture anyway.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(subsOn)} onClick={() => saveSubs(true)}>English</button>
          <button className={seg(!subsOn)} onClick={() => saveSubs(false)}>Off</button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Play trailer previews</p>
          <p className="text-xs text-text-3">When a poster's pop-out card has been open a moment, its trailer plays in it, muted (from YouTube; nothing is downloaded or kept). Off = the picture only.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(trailers)} onClick={() => { setTrailers(true); setTrailersOn(true); saveFlag({ trailers: true }) }}>On</button>
          <button className={seg(!trailers)} onClick={() => { setTrailers(false); setTrailersOn(false); saveFlag({ trailers: false }) }}>Off</button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Autoplay next episode</p>
          <p className="text-xs text-text-3">Counts down 10 seconds at the end of an episode, then plays the next one.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(autoplay)} onClick={() => { setAutoplay(true); saveFlag({ autoplay: true }) }}>On</button>
          <button className={seg(!autoplay)} onClick={() => { setAutoplay(false); saveFlag({ autoplay: false }) }}>Off</button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Auto-skip intro &amp; recap</p>
          <p className="text-xs text-text-3">Skips openings and recaps automatically (when skip times are known); with autoplay on, the ending starts the next-episode countdown.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(autoSkip)} onClick={() => { setAutoSkip(true); saveFlag({ autoSkip: true }) }}>On</button>
          <button className={seg(!autoSkip)} onClick={() => { setAutoSkip(false); saveFlag({ autoSkip: false }) }}>Off</button>
        </div>
      </div>
    </section>
  )
}

/** TV mode (src/lib/tv.ts): bigger text and remote-friendly navigation, for a PC on a TV. */
function TvSettings() {
  const [on, setOn] = useState(tvMode())
  const [start, setStart] = useState(tvStart())
  useEffect(() => { const f = () => setOn(tvMode()); window.addEventListener('tvmode', f); return () => window.removeEventListener('tvmode', f) }, [])
  const seg = (active: boolean) => `min-w-[3.5rem] px-4 py-1.5 text-center text-sm font-semibold ${active ? 'bg-accent text-white' : 'bg-bg-0 text-text-3 hover:text-text-1'}`
  return (
    <section className="space-y-3">
      <h2 className="font-display text-base font-semibold text-text-1">TV</h2>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">TV mode — bigger text and remote-friendly navigation</p>
          <p className="text-xs text-text-3">Arrow keys move between items, Enter opens, Back / Backspace goes back. In the player: ← → seek, ↑ ↓ volume, Enter pauses. F9 switches it on or off anywhere.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(on)} aria-pressed={on} onClick={() => setTvMode(true)}>On</button>
          <button className={seg(!on)} aria-pressed={!on} onClick={() => setTvMode(false)}>Off</button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Start in TV mode</p>
          <p className="text-xs text-text-3">Opens full screen in TV mode every time. For one start only: run the app with <span className="font-mono">--tv</span>.</p>
        </div>
        <div className="flex shrink-0 overflow-hidden rounded-[4px] border border-border">
          <button className={seg(start)} aria-pressed={start} onClick={() => { setTvStart(true); setStart(true) }}>On</button>
          <button className={seg(!start)} aria-pressed={!start} onClick={() => { setTvStart(false); setStart(false) }}>Off</button>
        </div>
      </div>
    </section>
  )
}

/** The home-server player (movies and TV from Jellyfin): which audio language and subtitles it starts with. */
function HomePlayerPrefs() {
  const [p, setP] = useState<TrackPrefs>(DEFAULT_TRACK_PREFS)
  useEffect(() => { window.api?.db.getAppState(TRACK_PREFS_KEY).then(v => setP(parseTrackPrefs(v))).catch(() => {}) }, [])
  const save = (patch: Partial<TrackPrefs>) => { const next = { ...p, ...patch }; setP(next); window.api?.db.setAppState(TRACK_PREFS_KEY, JSON.stringify(next))?.catch(() => {}) }
  const sel = 'rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1'
  return (
    <section className="space-y-3">
      <h2 className="font-display text-base font-semibold text-text-1">Movies and TV from your home server</h2>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Audio language</p>
          <p className="text-xs text-text-3">A Korean show starts in Korean when the file has that track. Tamil movies and shows: Tamil audio, English subtitles when available — unless subtitles are Off. Another track than the file's first makes the server send a new stream.</p>
        </div>
        <select aria-label="Audio language" value={p.audio} onChange={e => save({ audio: e.target.value as TrackPrefs['audio'] })} className={sel}>
          <option value="original">Original language of the title</option>
          <option value="file">As the file says</option>
        </select>
      </div>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text-1">Subtitles</p>
          <p className="text-xs text-text-3">Text subtitles of the file. A language you pick in the player is kept for the rest of that title. Anime keeps the file's own choice.</p>
        </div>
        <select aria-label="Subtitles" value={p.subs} onChange={e => save({ subs: e.target.value as TrackPrefs['subs'] })} className={sel}>
          <option value="foreign">English when the audio isn't English</option>
          <option value="english">Always English</option>
          <option value="tamil">Tamil when available</option>
          <option value="off">Off</option>
        </select>
      </div>
    </section>
  )
}

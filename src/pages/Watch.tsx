import { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate, useSearchParams } from 'react-router-dom'
import type { Anime, LibraryEntry, PlayerState, ResolveResult, SkipTime } from '@/types'
import TopNav from '@/components/TopNav'
import { dayKey } from '@/lib/stats'
import AudioToggle from '@/components/AudioToggle'
import EpisodeCard from '@/components/EpisodeCard'
import { airedFromMeta, getEpisodeFlags, getEpisodeMeta, withFlags, type EpisodeMeta } from '@/lib/episodes'
import { stripHtml } from '@/lib/watch'
import { recordStarted, recordWatched } from '@/lib/progress'
import { clearResume, fmtTime, getResume, loadResume, setResume } from '@/lib/resume'
import { displayTitle } from '@/lib/title'
import { getShowPrefs, loadShowPrefs, setShowPrefs, withShowPrefs } from '@/lib/showprefs'
import { SLEEP_CHOICES, STARTED_AFTER, STILL_WATCHING_AFTER, bingeStep, isWatched, resumeDone, episodeTag, shouldAskStillWatching, sleepChoiceLabel, sleepDue, sleepRemaining, startSleep, type SleepChoice, type SleepTimer } from '@/lib/player'
import { announceCompleted } from '@/components/FinishedModal'
import { PLAYBACK_LATER, completionTotal, isAnime } from '@/lib/media'

const MAX_AUTO_SWITCHES = 3
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]
type QualityPref = 'max' | 'auto'
type Audio = 'sub' | 'dub'
interface PlayerPrefs { rate: number; quality: QualityPref; subs: { on: boolean; lang: string }; autoplay: boolean; autoSkip: boolean }
const DEFAULT_PREFS: PlayerPrefs = { rate: 1, quality: 'max', subs: { on: true, lang: 'en' }, autoplay: true, autoSkip: false }
const COUNTDOWN = 10

// Sites with Sub/Dub server buttons on one episode page: click the first server of the wanted language.
const PAGE_AUDIO_SCRIPT = (audio: 'sub' | 'dub') => `(() => {
  const want = ${JSON.stringify(audio)}
  const norm = s => (s || '').replace(/\\s+/g, ' ').trim().toLowerCase().replace(/:$/, '')
  const pick = b => { if (/\\b(selected|active|current)\\b/.test(b.className)) return 'already'; b.click(); return 'clicked' }
  for (const l of document.querySelectorAll('label, span, b, strong, h4, h5, li, div')) {
    if (l.children.length > 1 || norm(l.textContent) !== want) continue
    const group = l.closest('.server-group, [class*="server"], li, ul') || l.parentElement
    const btn = group && group.querySelector('button, a[href], option')
    if (btn) return pick(btn)
  }
  const direct = [...document.querySelectorAll('button, a, [role="tab"]')].find(e => norm(e.textContent) === want)
  return direct ? pick(direct) : 'none'
})()`

// Page states that mean "this domain is broken" (as opposed to a Cloudflare challenge the user can solve).
const DEAD_PAGE = /\b(404|not found|page not found|domain.*for sale|buy this domain|account suspended|coming soon|bad gateway|service unavailable|error 52\d|web server is down)\b/i
const CHALLENGE = /just a moment|checking your browser|attention required|verify you are human|ddos-guard/i

/**
 * The player only ever opens for anime: it resolves episodes on the streaming sources, which have nothing to do with a
 * movie / TV row. The row's type is read before the player (and its source lookup) is mounted at all.
 */
export default function Watch() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  // The answer is kept with the id it is for: after a route change the old answer never mounts the player for the new id.
  const [checked, setChecked] = useState<{ id?: string; kind: 'anime' | 'other' | 'error' } | null>(null)
  useEffect(() => {
    if (!window.api) return
    let live = true
    window.api.db.getAnime(Number(id)).then(a => { if (live) setChecked({ id, kind: isAnime(a) ? 'anime' : 'other' }) }, () => { if (live) setChecked({ id, kind: 'error' }) })
    return () => { live = false }
  }, [id])
  const kind = !window.api ? 'anime' : checked?.id === id ? checked!.kind : 'loading'
  if (kind === 'anime') return <WatchPlayer />
  return (
    <div data-theme="dark" className="flex h-screen flex-col items-center justify-center gap-4 bg-bg-0 text-text-2">
      {kind !== 'loading' && <>
        <p>{kind === 'other' ? `${PLAYBACK_LATER}.` : 'Could not load this title.'}</p>
        <button onClick={() => navigate(`/anime/${id}`, { replace: true })} className="rounded-[4px] border border-border px-4 py-2 text-sm text-text-1 hover:bg-bg-1">Back to the title page</button>
      </>}
    </div>
  )
}

function WatchPlayer() {
  const { id, ep } = useParams<{ id: string; ep: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()

  const title = searchParams.get('title') ?? ''
  const titleEn = searchParams.get('titleEn') ?? undefined
  const malId = searchParams.get('malId') ? Number(searchParams.get('malId')) : undefined
  const totalEps = searchParams.get('total') ? Number(searchParams.get('total')) : undefined
  const epNum = Number(ep)

  const webviewRef = useRef<any>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const [loading, setLoading] = useState(true)
  const [resolving, setResolving] = useState(true)
  const [result, setResult] = useState<ResolveResult | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [skips, setSkips] = useState<SkipTime[]>([])
  const [activeSkip, setActiveSkip] = useState<SkipTime | null>(null)
  const [watchMarked, setWatchMarked] = useState(false)
  const [nearEnd, setNearEnd] = useState(false)
  // Resume + autoplay
  const [countdown, setCountdown] = useState<number | null>(null)
  const [resumedFrom, setResumedFrom] = useState<number | null>(null)
  const resumeTargetRef = useRef<number | null | undefined>(undefined) // undefined = not decided yet
  const resumeTriesRef = useRef(0)
  const [videoFs, setVideoFs] = useState(false)
  const videoFsRef = useRef(false)
  // Whether the window was full screen when the page opened (TV mode, F11): leaving the video's full screen goes back to that.
  // ponytail: judged by the window covering the whole screen; an IPC asking the window if this ever misjudges.
  const wasFullscreen = useRef(window.outerWidth >= screen.width && window.outerHeight >= screen.height)
  // Theater mode: the player takes the full width and the episode list moves underneath. Remembered.
  const [theater, setTheaterState] = useState(() => { try { return localStorage.getItem('watch_theater') === 'on' } catch { return false } })
  const toggleTheater = useCallback(() => setTheaterState(v => { try { localStorage.setItem('watch_theater', v ? 'off' : 'on') } catch { /* */ } return !v }), [])
  // Video only: hide the site's page around the video (pinned inside the webview by the main process). Remembered.
  const [videoOnly, setVideoOnly] = useState(() => { try { return localStorage.getItem('watch_video_only') === 'on' } catch { return false } })
  const videoOnlyRef = useRef(videoOnly)
  videoOnlyRef.current = videoOnly
  const toggleVideoOnly = useCallback(async () => {
    const on = !videoOnlyRef.current
    setVideoOnly(on)
    try { localStorage.setItem('watch_video_only', on ? 'on' : 'off') } catch { /* */ }
    let wid: number | null = null
    try { wid = webviewRef.current?.getWebContentsId() ?? null } catch { /* no webview yet */ }
    if (wid == null) return
    const pinned = await window.api.stream.player(wid, { type: 'videoOnly', on }).catch(() => null)
    if (on && !pinned && videoOnlyRef.current) setNotice("Video only: couldn't find the video on this page yet — it applies once the video loads")
  }, [])
  const startedRef = useRef(false)
  const toggleFullscreenRef = useRef<() => void>(() => {})
  videoFsRef.current = videoFs
  const lastSaveRef = useRef(0)
  const skippedRef = useRef<Set<string>>(new Set())
  const countdownCancelledRef = useRef(false)
  // "Still watching?": episodes auto-advanced in a row without any input (this page instance lives across episodes).
  const bingeRef = useRef(0)
  const [stillWatching, setStillWatching] = useState(false)
  // Sleep timer: when it fires the video is paused and autoplay stops. Not remembered between visits.
  const [sleep, setSleep] = useState<SleepTimer>({ mode: 'off' })
  const [sleepChoice, setSleepChoice] = useState<SleepChoice>('off')
  const [sleepLeft, setSleepLeft] = useState<number | null>(null)
  const sleepRef = useRef<SleepTimer>(sleep)
  sleepRef.current = sleep
  // After the timer fires, the poll keeps the video paused (the pause may land while the next episode is still
  // loading) until you touch anything.
  const sleepingRef = useRef(false)
  const chooseSleep = useCallback((c: SleepChoice) => {
    setSleepChoice(c); setSleep(startSleep(c, Date.now()))
    if (c === 'episode') setCountdown(null) // a next-episode countdown already running would skip past "this episode"
  }, [])
  const fireSleep = useCallback(() => {
    sleepingRef.current = true
    sleepRef.current = { mode: 'off' }
    setSleep({ mode: 'off' })
    setSleepChoice('off')
    countdownCancelledRef.current = true
    setCountdown(null)
    setStillWatching(false)
    let wid: number | null = null
    try { wid = webviewRef.current?.getWebContentsId() ?? null } catch { /* no webview */ }
    if (wid != null) window.api.stream.player(wid, { type: 'pause' }).catch(() => {})
    setNotice('Sleep timer: playback paused')
  }, [])
  useEffect(() => {
    if (sleep.mode !== 'time') { setSleepLeft(null); return }
    const tick = () => { if (sleepDue(sleep, Date.now(), false)) fireSleep(); else setSleepLeft(sleepRemaining(sleep, Date.now())) }
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [sleep, fireSleep])
  useEffect(() => {
    const onInput = () => { sleepingRef.current = false; bingeRef.current = bingeStep(bingeRef.current, 'input') }
    const events = ['keydown', 'pointerdown', 'wheel'] as const
    events.forEach(ev => window.addEventListener(ev, onInput, { capture: true, passive: true }))
    return () => events.forEach(ev => window.removeEventListener(ev, onInput, { capture: true }))
  }, [])
  useEffect(() => { loadResume().catch(() => {}) }, [])
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [onEpisodePage, setOnEpisodePage] = useState(false)
  const [sourceMenu, setSourceMenu] = useState(false)
  const [moreMenu, setMoreMenu] = useState(false)
  const [player, setPlayer] = useState<PlayerState | null>(null)
  const [prefs, setPrefs] = useState<PlayerPrefs>(DEFAULT_PREFS)
  const prefsRef = useRef<PlayerPrefs>(DEFAULT_PREFS)
  const [anime, setAnime] = useState<Anime | null>(null)
  const [entry, setEntry] = useState<LibraryEntry | null>(null)
  const [watchedSet, setWatchedSet] = useState<Set<number>>(new Set())
  const [epMeta, setEpMeta] = useState<Map<number, EpisodeMeta>>(new Map())
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkValue, setLinkValue] = useState('')
  const [linkBusy, setLinkBusy] = useState(false)
  const upNextRef = useRef<HTMLDivElement>(null)

  // Series info for the title block + Up Next list.
  useEffect(() => {
    if (!id || !window.api) return
    const animeId = Number(id)
    window.api.db.getAnime(animeId).then(a => {
      setAnime(a)
      anilistIdRef.current = a?.anilist_id ?? undefined
      if (a?.anilist_id) getEpisodeMeta(a.anilist_id).then(async meta => {
        setEpMeta(meta)
        // Filler / recap markers arrive afterwards (cached after the first look-up).
        const flags = await getEpisodeFlags(a.mal_id, a.episodes_total)
        if (flags && anilistIdRef.current === a.anilist_id) setEpMeta(withFlags(meta, flags))
      }).catch(() => {})
    }).catch(() => {})
    window.api.db.getLibraryEntry(animeId).then(setEntry).catch(() => {})
    window.api.db.getWatchEvents(animeId).then(ev => setWatchedSet(new Set(ev.map(e => e.episode)))).catch(() => {})
  }, [id, epNum])

  // Keep the current episode in view in the Up Next list.
  useEffect(() => {
    const el = upNextRef.current?.querySelector('[data-current="true"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [epNum, anime])

  // Refs mirror state for use inside long-lived webview listeners.
  const excludedRef = useRef<string[]>([])
  const switchesRef = useRef(0)
  const resultRef = useRef<ResolveResult | null>(null)
  const watchMarkedRef = useRef(false)
  useEffect(() => { resultRef.current = result }, [result])
  useEffect(() => { watchMarkedRef.current = watchMarked }, [watchMarked])
  useEffect(() => { prefsRef.current = prefs }, [prefs])

  // Preferences persist across episodes and restarts. What this show remembers (its speed) is laid over the
  // global defaults; shows with no memory just get the defaults.
  const globalRateRef = useRef(DEFAULT_PREFS.rate)
  useEffect(() => {
    if (!window.api) return
    Promise.all([window.api.db.getAppState('player_prefs'), loadShowPrefs()]).then(([v]) => {
      let global = DEFAULT_PREFS
      try { if (v) global = { ...DEFAULT_PREFS, ...JSON.parse(v) } } catch { /* */ }
      globalRateRef.current = global.rate
      const next = withShowPrefs(global, getShowPrefs(Number(id)))
      prefsRef.current = next
      setPrefs(next)
    }).catch(() => {})
  }, [id])
  const savePrefs = useCallback((next: PlayerPrefs) => {
    // A speed change is remembered for this show (route id = the show's DB id) and becomes the starting speed for
    // shows that have no memory of their own; shows that do remember a speed keep theirs.
    if (id && Math.abs(next.rate - prefsRef.current.rate) > 0.001) { setShowPrefs(Number(id), { rate: next.rate }); globalRateRef.current = next.rate }
    prefsRef.current = next
    setPrefs(next)
    window.api?.db.setAppState('player_prefs', JSON.stringify({ ...next, rate: globalRateRef.current })).catch(() => {})
  }, [id])

  const wcId = (): number | null => {
    try { return webviewRef.current?.getWebContentsId() ?? null } catch { return null }
  }

  const setSpeed = useCallback((rate: number) => {
    savePrefs({ ...prefsRef.current, rate })
    const id = wcId()
    if (id != null) window.api.stream.player(id, { type: 'rate', rate }).catch(() => {})
    setPlayer(p => p ? { ...p, rate } : p)
  }, [savePrefs])

  const stepSpeed = useCallback((dir: 1 | -1) => {
    const cur = prefsRef.current.rate
    const i = SPEEDS.findIndex(sp => sp >= cur - 0.001)
    const next = SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))]
    setSpeed(next)
    setNotice(`Speed ${next}x`)
  }, [setSpeed])

  // Sub/Dub is chosen per show (falls back to the default from Settings).
  const [audio, setAudio] = useState<Audio | null>(null)
  const audioRef = useRef<Audio>('sub')
  const anilistIdRef = useRef<number | undefined>(undefined)
  const skipResolveRef = useRef(false)
  useEffect(() => {
    if (!id || !window.api) { setAudio('sub'); return }
    // (loadShowPrefs: the show's preferred source must be known before the first resolve)
    Promise.all([window.api.db.getAppState(`audio_show_${id}`), window.api.db.getAppState('audio_pref'), window.api.db.getAnime(Number(id)), loadShowPrefs()])
      .then(([show, def, animeRow]) => {
        anilistIdRef.current = animeRow?.anilist_id ?? undefined
        const a: Audio = (show ?? def) === 'dub' ? 'dub' : 'sub'
        audioRef.current = a
        setAudio(a)
      })
      .catch(() => setAudio('sub'))
  }, [id])

  /** Switch this show to Sub or Dub (all episodes). `reload` re-resolves the current episode. */
  const changeAudio = useCallback((a: Audio, reload = true) => {
    if (a === audioRef.current) return
    audioRef.current = a
    if (id) window.api?.db.setAppState(`audio_show_${id}`, a).catch(() => {})
    if (!reload) skipResolveRef.current = true
    setAudio(a)
    setNotice(`${a === 'dub' ? 'Dub' : 'Sub'} selected for every episode of this show`)
  }, [id])

  const resolve = useCallback(async (opts: { providerId?: string; reason?: string } = {}) => {
    setResolving(true)
    setLoading(true)
    setOnEpisodePage(false)
    try {
      const r = await window.api.stream.resolveEpisode(title, epNum, {
        // The source you picked for this show is tried first; the others stay as fallbacks.
        titleEn, providerId: opts.providerId ?? getShowPrefs(Number(id))?.providerId, excludeOrigins: excludedRef.current, audio: audioRef.current, anilistId: anilistIdRef.current,
      })
      setResult(r)
      if (r.audioFallback) setNotice(`No dub found for episode ${epNum} — playing the sub instead`)
      if (opts.reason && r.url) setNotice(`${opts.reason} — switched to ${r.providerName ?? 'another source'} (${new URL(r.url).hostname})`)
      if (!r.url) setLoading(false)
    } catch {
      setResult(null)
      setLoading(false)
    } finally {
      setResolving(false)
    }
  }, [title, titleEn, epNum, id])

  // Resolve on episode or language change.
  useEffect(() => {
    if (!audio) return
    if (skipResolveRef.current) { skipResolveRef.current = false; return }
    excludedRef.current = []
    switchesRef.current = 0
    setWatchMarked(false)
    setNearEnd(false)
    setActiveSkip(null)
    setSkips([])
    setNotice(null)
    setCountdown(null)
    setStillWatching(false)
    setResumedFrom(null)
    resumeTargetRef.current = undefined
    resumeTriesRef.current = 0
    skippedRef.current = new Set()
    countdownCancelledRef.current = false
    resolve()
    if (malId) window.api?.stream.getSkipTimes(malId, epNum).then(s => { if (s?.length) setSkips(s) }).catch(() => {})
  }, [title, epNum, malId, resolve, audio])

  /** Mark the current origin as failed and try the next domain/provider. */
  const failover = useCallback((reason: string) => {
    const r = resultRef.current
    if (!r?.origin) return
    window.api.stream.reportFailure(r.url, reason).catch(() => {})
    if (switchesRef.current >= MAX_AUTO_SWITCHES) {
      setNotice(`${reason}. Stopped after ${MAX_AUTO_SWITCHES} automatic switches — pick a source manually.`)
      setLoading(false)
      return
    }
    switchesRef.current++
    excludedRef.current = [...excludedRef.current, r.origin]
    resolve({ reason: `${new URL(r.origin).hostname}: ${reason}` })
  }, [resolve])

  // Blocked navigations / downloads / popups from the hardened session.
  useEffect(() => window.api?.stream.onBlocked(info => {
    const what = info.kind === 'download' ? 'Blocked a download' : info.kind === 'popup' ? 'Blocked a popup' : 'Blocked navigation'
    setNotice(`${what}: ${info.detail}`)
  }), [])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(t)
  }, [notice])

  const markWatched = useCallback(async () => {
    if (!id || watchMarkedRef.current) return
    watchMarkedRef.current = true
    setWatchMarked(true)
    setWatchedSet(prev => new Set(prev).add(epNum))
    try {
      // One progress per show regardless of Sub/Dub; the language is only noted in the history.
      // The count that finishes the show: the one the page was opened with, else the shared rule (for an anime: its episode count, as before).
      // (Asked for only after the history row is written, inside recordWatched: a failed lookup cannot lose that row.)
      const total = async () => { const row = totalEps ? null : await window.api?.db.getAnime(Number(id)); return totalEps ?? (row ? completionTotal(row) : null) }
      const update = await recordWatched(Number(id), epNum, `in-app · ${audioRef.current}`, total) // shared with the home-server player
      if (update?.my_status === 'completed') { setNotice('Series completed 🎉 — marked as Completed in your lists'); announceCompleted(Number(id)) }
    } catch { /* non-fatal */ }
  }, [id, epNum, totalEps])

  /** The episode is really playing: a show you hadn't started (or had shelved) becomes Watching right away. */
  const markStarted = useCallback(async () => {
    if (!id || startedRef.current) return
    startedRef.current = true
    try {
      if (await recordStarted(Number(id))) setNotice('Added to Watching') // shared with the home-server player
    } catch { /* non-fatal */ }
  }, [id])

  // Poll the in-page controller (reaches cross-origin player iframes via the main process).
  useEffect(() => {
    if (!onEpisodePage) { setPlayer(null); return }
    const timer = setInterval(async () => {
      const webContentsId = wcId()
      if (webContentsId == null) return
      const info = await window.api.stream.player(webContentsId, {
        type: 'state', prefs: {
          rate: prefsRef.current.rate, mode: prefsRef.current.quality, subs: prefsRef.current.subs, audio: audioRef.current,
          flags: { autoplay: prefsRef.current.autoplay, autoSkip: prefsRef.current.autoSkip },
        },
      }).catch(() => null)
      setPlayer(info)
      // Re-applied every poll (a cheap no-op while pinned) so it survives episode changes and server switches.
      if (info && videoOnlyRef.current) window.api.stream.player(webContentsId, { type: 'videoOnly', on: true }).catch(() => {})
      for (const req of info?.requests ?? []) {
        if (req.type === 'audio') changeAudio(req.value)
        else if (req.type === 'autoplay') savePrefs({ ...prefsRef.current, autoplay: req.value })
        else if (req.type === 'autoskip') savePrefs({ ...prefsRef.current, autoSkip: req.value })
      }
      if (info?.input) { sleepingRef.current = false; bingeRef.current = bingeStep(bingeRef.current, 'input') }
      if (sleepingRef.current && info && !info.paused) window.api.stream.player(webContentsId, { type: 'pause' }).catch(() => {})
      if (!info || !info.duration) return
      const animeId = Number(id) // route param: the show's id (NOT the webview id)

      // Resume where you left off. Decide once the real video is loaded (durations match — not a pre-roll ad),
      // then re-seek a few times if the site's player snaps back to the start when playback begins.
      if (resumeTargetRef.current === undefined) {
        const pos = getResume(animeId, epNum)
        if (!pos) resumeTargetRef.current = null
        else if (Math.abs(pos.d - info.duration) < 120) {
          resumeTargetRef.current = pos.t > 30 && pos.t < info.duration - 60 ? pos.t : null
          if (resumeTargetRef.current != null) setResumedFrom(pos.t)
        }
        // Length doesn't match the saved one. A short clip in front of a full episode is a pre-roll ad:
        // keep waiting for the real video. Anything else (other source / different cut) → the saved
        // position is stale: skip it so normal saving starts and replaces it.
        else if (!(info.duration < 240 && pos.d >= 480)) { resumeTargetRef.current = null; clearResume(animeId, epNum) }
      }
      const target = resumeTargetRef.current
      const resuming = target != null && resumeTriesRef.current < 6
      if (resuming) {
        if (info.time >= target! - 8) resumeTriesRef.current = 99 // landed
        else if (info.time < 40) { resumeTriesRef.current++; window.api.stream.player(webContentsId, { type: 'seek', time: target! }).catch(() => {}) }
        else resumeTriesRef.current = 99 // you moved somewhere else yourself
      }
      // Save position every ~5 s of playback (not while a resume is still settling).
      if (!resuming && target !== undefined && !info.paused && Math.abs(info.time - lastSaveRef.current) >= 5) {
        lastSaveRef.current = info.time
        setResume(animeId, epNum, info.time, info.duration)
      }

      // Auto-skip intro / recap / outro. With autoplay on (and a next episode) the outro starts the countdown instead.
      const seg = skips.find(sk => info.time >= sk.startTime && info.time < sk.endTime)
      const hasNextEp = !totalEps || epNum < totalEps
      const isOutro = !!seg && (seg.type === 'ed' || seg.type === 'mixed-ed')
      const outro = isOutro && prefsRef.current.autoSkip && prefsRef.current.autoplay && hasNextEp
      if (seg && prefsRef.current.autoSkip && !outro) {
        const key = `${seg.type}:${seg.startTime}`
        if (!skippedRef.current.has(key)) {
          skippedRef.current.add(key)
          window.api.stream.player(webContentsId, { type: 'seek', time: seg.endTime }).catch(() => {})
          setNotice(isOutro ? 'Skipped outro' : seg.type === 'recap' ? 'Skipped recap' : 'Skipped intro')
        }
      }
      // Autoplay: start the next-episode countdown at the end (or when the outro starts, if auto-skip is on).
      const ended = info.duration - info.time < 2
      if (sleepDue(sleepRef.current, Date.now(), ended)) fireSleep()
      // "Sleep at the end of this episode" also holds back the outro countdown.
      if (prefsRef.current.autoplay && hasNextEp && !countdownCancelledRef.current && sleepRef.current.mode !== 'episode' && (ended || outro)) {
        // Several episodes in a row with nobody touching anything: ask instead of playing on.
        if (shouldAskStillWatching(bingeRef.current)) { countdownCancelledRef.current = true; setStillWatching(true) }
        else setCountdown(c => c ?? COUNTDOWN)
      }
      // Speed/quality picked in the in-player ⚙ menu → remember for next episodes.
      const pr = prefsRef.current
      const mode: QualityPref | null = info.mode === 'max' || info.mode === 'auto' ? info.mode : null
      const subsChanged = info.subs.tracks.length > 0 && (info.subs.on !== pr.subs.on || info.subs.lang !== pr.subs.lang)
      if (Math.abs(info.rate - pr.rate) > 0.01 || (mode && mode !== pr.quality) || subsChanged)
        savePrefs({ ...pr, rate: info.rate, quality: mode ?? pr.quality, subs: subsChanged ? { on: info.subs.on, lang: info.subs.lang } : pr.subs })
      if (info.exitFs && videoFsRef.current) toggleFullscreenRef.current()
      if (info.events.length) setNotice(info.events[info.events.length - 1])
      setActiveSkip(skips.find(sk => info.time >= sk.startTime && info.time < sk.endTime) ?? null)
      if (resumeTargetRef.current !== undefined) { // undefined = a pre-roll ad is still in front of the episode
        if (!info.paused && info.time > STARTED_AFTER) markStarted()
        if (isWatched(info.time, info.duration)) markWatched()
        if (resumeDone(info.time, info.duration)) clearResume(animeId, epNum)
      }
      setNearEnd(info.duration - info.time < 30)
    }, 1500)
    return () => clearInterval(timer)
  }, [skips, onEpisodePage, markWatched, savePrefs, changeAudio, fireSleep, id, epNum, totalEps])

  // Next-episode countdown.
  useEffect(() => {
    if (countdown == null) return
    if (countdown <= 0) { setCountdown(null); bingeRef.current = bingeStep(bingeRef.current, 'auto'); navigateEp(epNum + 1); return }
    const t = setTimeout(() => setCountdown(c => (c == null ? null : c - 1)), 1000)
    return () => clearTimeout(t)
  }, [countdown]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSkip = useCallback(() => {
    const id = wcId()
    if (!activeSkip || id == null) return
    window.api.stream.player(id, { type: 'seek', time: activeSkip.endTime }).catch(() => {})
    setActiveSkip(null)
  }, [activeSkip])

  // ponytail: the webview lives in this page, so PiP ends when you leave the Watch page. Keeping it alive
  // across pages means hoisting the webview into the app shell.
  const togglePip = useCallback(async () => {
    const wid = wcId()
    const r = wid != null ? await window.api.stream.player(wid, { type: 'pip' }).catch(() => null) : null
    setNotice(r === 'on' ? 'Picture-in-picture on — it stays open while you are on this page'
      : r === 'off' ? 'Picture-in-picture off'
      : r ? `Picture-in-picture isn't available for this video (${r.replace(/^error: /, '')})` : 'Picture-in-picture: no video is playing yet')
  }, [])

  const takeScreenshot = useCallback(async () => {
    const wid = wcId()
    if (wid == null) { setNotice('Screenshot: no video is playing yet'); return }
    const show = anime ? displayTitle(anime) : (titleEn ?? title)
    const b = webviewRef.current?.getBoundingClientRect?.() // where the player sits in the window, for the capture fallback
    const r = await window.api.stream.screenshot(wid, { show, ep: epNum, view: b && { x: b.left, y: b.top, w: b.width, h: b.height } }).catch(() => null)
    setNotice(r?.ok ? (r.via === 'page' ? `This video blocks frame grabs — saved a capture of the whole player page: ${r.path}`
        : `Screenshot saved: ${r.path}${r.via === 'capture' ? ' (captured from the screen — this video blocks frame grabs)' : ''}`)
      : `Screenshot failed: ${r?.message ?? 'unknown error'}`)
  }, [anime, title, titleEn, epNum])

  // Opens the page that's playing right now in your normal browser (falls back to a web search if nothing is loaded).
  const openInBrowser = () => {
    let url = ''
    try { url = webviewRef.current?.getURL?.() ?? '' } catch { /* webview not ready */ }
    if (!/^https:/.test(url)) url = resultRef.current?.url ?? ''
    if (!/^https:/.test(url)) url = `https://www.google.com/search?q=${encodeURIComponent(`${titleEn ?? title} episode ${epNum} watch online`)}`
    window.open(url, '_blank')
  }

  /** Click the Sub/Dub server on sites that keep both on one page. */
  const applyPageAudio = useCallback(async (announce = true) => {
    const wv = webviewRef.current
    if (!wv || !resultRef.current?.audioOnPage) return
    try {
      const want = resultRef.current.audio ?? audioRef.current
      const r = await wv.executeJavaScript(PAGE_AUDIO_SCRIPT(want))
      if (r === 'clicked' && announce) setNotice(`Switched to ${want === 'dub' ? 'Dub' : 'Sub'} on this page`)
      if (r === 'none' && want === 'dub' && announce) setNotice("Couldn't find a Dub button on this page — pick it on the site if it's there")
    } catch { /* page still loading */ }
  }, [])
  useEffect(() => { if (result?.audioOnPage) { const t = setTimeout(() => applyPageAudio(), 600); return () => clearTimeout(t) } }, [result, applyPageAudio])

  // Fullscreen = the VIDEO fills the screen: ask the site's player to go fullscreen; the webview then reports
  // it (enter-html-full-screen) and we stretch the player box over the whole window.
  const toggleFullscreen = useCallback(async () => {
    if (videoFsRef.current) { // leave: exit from the page's top document (works whichever frame went fullscreen)
      try { await webviewRef.current?.executeJavaScript('document.exitFullscreen()', true) } catch { /* already out */ }
      setVideoFs(false)
      window.api.app.setFullscreen(wasFullscreen.current).catch(() => {}) /* back to how the window was */
      return
    }
    const wid = wcId()
    const ok = wid != null ? await window.api.stream.player(wid, { type: 'fullscreen' }).catch(() => null) : null
    if (ok) return
    // No video found yet: fall back to making the player box fullscreen.
    if (!containerRef.current) return
    if (document.fullscreenElement) document.exitFullscreen()
    else containerRef.current.requestFullscreen()
  }, [])
  toggleFullscreenRef.current = toggleFullscreen
  useEffect(() => () => { window.api?.app.setFullscreen(wasFullscreen.current).catch(() => {}) /* back to how the window was */ }, [])

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [])

  const navigateEp = useCallback((next: number) => {
    const params = new URLSearchParams({ title })
    if (titleEn) params.set('titleEn', titleEn)
    if (malId) params.set('malId', String(malId))
    if (totalEps) params.set('total', String(totalEps))
    navigate(`/watch/${id}/${next}?${params}`, { replace: true })
  }, [title, titleEn, malId, totalEps, id, navigate])

  const hasNext = !totalEps || epNum < totalEps

  // Keyboard media keys (play/pause, next, previous) work while this page is open.
  useEffect(() => {
    window.api?.app.setMediaKeys(true).catch(() => {})
    return () => { window.api?.app.setMediaKeys(false).catch(() => {}) }
  }, [])
  useEffect(() => window.api?.app.onMediaKey(key => {
    sleepingRef.current = false
    bingeRef.current = bingeStep(bingeRef.current, 'input')
    if (key === 'next') { if (hasNext) navigateEp(epNum + 1) }
    else if (key === 'previous') { if (epNum > 1) navigateEp(epNum - 1) }
    else { const wid = wcId(); if (wid != null) window.api.stream.player(wid, { type: 'playpause' }).catch(() => {}) }
  }), [hasNext, epNum, navigateEp])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || e.ctrlKey || e.metaKey || e.altKey) return
      switch (e.key) {
        case 'v': toggleVideoOnly(); break
        case 'i': togglePip(); break
        case 'c': takeScreenshot(); break
        case 's': if (activeSkip) handleSkip(); break
        case 'f': toggleFullscreen(); break
        case 't': toggleTheater(); break
        case 'n': if (hasNext) navigateEp(epNum + 1); break
        case 'p': if (epNum > 1) navigateEp(epNum - 1); break
        case ']': case '>': stepSpeed(1); break
        case '[': case '<': stepSpeed(-1); break
        case 'Escape':
          if (videoFs) toggleFullscreen()
          else if (isFullscreen) document.exitFullscreen()
          else navigate(`/anime/${id}`, { replace: true })
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeSkip, isFullscreen, videoFs, id, toggleTheater, toggleVideoOnly, togglePip, takeScreenshot, handleSkip, toggleFullscreen, navigate, navigateEp, epNum, hasNext, stepSpeed])

  const skipLabel = activeSkip?.type === 'op' ? 'Skip Intro'
    : activeSkip?.type === 'ed' ? 'Skip Outro'
    : activeSkip?.type === 'recap' ? 'Skip Recap'
    : activeSkip ? 'Skip' : ''

  // Webview listeners are attached once per element; they read state through refs.
  const attachWebview = useCallback((wv: any) => {
    const detect = async (url: string) => {
      try {
        const learned = await window.api.stream.learnFromUrl(title, url, epNum)
        if (!learned) { setOnEpisodePage(false); return }
        if (learned.onEpisode && learned.audio === 'dub' && audioRef.current !== 'dub' && !resultRef.current?.audioOnPage) changeAudio('dub', false)
        if (learned.redirect && learned.redirect !== url) { wv.loadURL(learned.redirect); return }
        setOnEpisodePage(learned.onEpisode)
      } catch { /* */ }
    }

    wv.addEventListener('did-navigate', () => detect(wv.getURL()))
    wv.addEventListener('did-navigate-in-page', (e: any) => { if (e.isMainFrame) detect(wv.getURL()) })

    wv.addEventListener('did-finish-load', async () => {
      setLoading(false)
      wv.insertCSS(`
        [class*="ads"]:not(video):not([class*="player"]), [id*="ads"]:not(video), [class*="popup"], .adsbygoogle,
        div[data-ad], iframe[src*="/ads"], iframe[src*="doubleclick"], [class*="sponsor"] { display: none !important; }
      `).catch(() => {})
      // Detect dead/parked pages that loaded "successfully".
      try {
        const page = await wv.executeJavaScript(`({ title: document.title, text: (document.body?.innerText || '').slice(0, 600) })`)
        const sample = `${page.title}\n${page.text}`
        if (CHALLENGE.test(sample)) {
          setNotice('This site is showing a bot check — complete it below and playback will continue.')
        } else if (DEAD_PAGE.test(page.title)) {
          failover('page is dead or parked')
        }
      } catch { /* */ }
    })

    wv.addEventListener('enter-html-full-screen', () => { setVideoFs(true); window.api.app.setFullscreen(true).catch(() => {}) })
    wv.addEventListener('leave-html-full-screen', () => { setVideoFs(false); window.api.app.setFullscreen(wasFullscreen.current).catch(() => {}) /* back to how the window was */ })
    wv.addEventListener('did-stop-loading', () => { setTimeout(() => applyPageAudio(false), 800) })

    wv.addEventListener('did-fail-load', (e: any) => {
      // -3 = aborted (normal when navigating away)
      if (!e.isMainFrame || e.errorCode === -3) return
      failover(e.errorDescription || `load error ${e.errorCode}`)
    })
  }, [title, epNum, failover, changeAudio, applyPageAudio])

  const providers = result?.providers ?? []
  const total = totalEps ?? anime?.episodes_total ?? undefined
  const progress = entry?.progress ?? 0
  const currentMeta = epMeta.get(epNum)
  const backdrop = currentMeta?.thumbnail ?? anime?.banner_url ?? anime?.cover_url ?? null
  // Only list episodes that have aired (airing shows), never fewer than the one playing.
  const metaAired = airedFromMeta(epMeta)
  const upNextCount = Math.max(epNum,
    anime?.airing_status === 'RELEASING' && metaAired != null ? metaAired : (total ?? metaAired ?? Math.max(epNum + 12, progress + 1)))

  const submitLink = async () => {
    if (!linkValue.trim()) return
    setLinkBusy(true)
    try {
      const r = await window.api.stream.useLink(title, linkValue.trim(), epNum, { titleEn, anilistId: anilistIdRef.current, audio: audioRef.current })
      setNotice(r.message)
      if (r.ok && r.url) {
        const origin = new URL(r.url).origin
        setResult(prev => ({
          url: r.url!, isSearch: !!r.isSearch, providerId: r.providerId, origin, audioOnPage: r.audioOnPage, audio: r.audio, audioFallback: r.audioFallback,
          providerName: new URL(r.url!).hostname, tried: prev?.tried ?? [], providers: prev?.providers ?? [],
        }))
        setLinkOpen(false)
        setLinkValue('')
        setLoading(true)
      }
    } finally {
      setLinkBusy(false)
    }
  }

  const menuRow = 'flex w-full items-center justify-between rounded px-3 py-2 text-left text-sm text-text-2 hover:bg-bg-2 hover:text-text-1'
  const toolBtn = 'rounded-[4px] border border-border bg-bg-1 px-3 py-1.5 text-xs font-semibold text-text-2 hover:text-text-1 hover:bg-bg-2 disabled:opacity-50'

  return (
    <div data-theme="dark" className="flex h-screen flex-col overflow-hidden bg-bg-0">
      <TopNav />
      <div className="flex-1 overflow-y-auto">
        <div className={`mx-auto grid grid-cols-1 gap-6 px-4 py-5 lg:px-8 ${theater ? 'max-w-[2200px]' : 'max-w-[1800px] lg:grid-cols-[minmax(0,1fr)_380px]'}`}>
          {/* ---------- Player column ---------- */}
          <div className="min-w-0 space-y-4">
            <div ref={containerRef}
              className={`overflow-hidden bg-black ${videoFs ? 'fixed inset-0 z-[90]' : isFullscreen ? 'relative h-screen w-full' : `relative mx-auto aspect-video w-full rounded-[6px] shadow-2xl ${theater ? 'max-w-[calc((100vh-150px)*16/9)]' : ''}`}`}>
              {result?.url && (
                <webview
                  key={result.url}
                  ref={(el: any) => {
                    if (el && el !== webviewRef.current) {
                      webviewRef.current = el
                      attachWebview(el)
                    }
                  }}
                  src={result.url}
                  className="absolute inset-0 h-full w-full"
                  // @ts-ignore
                  partition="persist:streaming"
                />
              )}

              {!result?.url && backdrop && (
                <img src={backdrop} alt="" className="absolute inset-0 h-full w-full scale-105 object-cover opacity-40 blur-sm" />
              )}

              {loading && (
                <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/60">
                  <div className="h-10 w-10 animate-spin rounded-full border-4 border-accent/30 border-t-accent" />
                  <div className="text-sm font-semibold text-text-1">{resolving ? 'Finding a safe source…' : 'Loading…'}</div>
                  <div className="text-xs text-text-2">E{epNum}{currentMeta?.title ? ` - ${currentMeta.title}` : ''}</div>
                </div>
              )}

              {!resolving && !result?.url && (
                <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-6">
                  <div className="max-w-md space-y-3 rounded-card bg-bg-1/90 p-6 text-center shadow-2xl backdrop-blur">
                    <p className="font-display text-lg font-bold text-text-1">Couldn't find this episode</p>
                    <p className="text-sm text-text-3">
                      No source has a domain that passed the safety checks. Paste a link from a site you trust, or add one in Settings.
                    </p>
                    {!!result?.tried.length && (
                      <ul className="space-y-0.5 text-left text-xs text-text-3">
                        {result.tried.map((t, i) => <li key={i}>• {t.providerId}{t.origin ? ` (${new URL(t.origin).hostname})` : ''}: {t.reason}</li>)}
                      </ul>
                    )}
                    <div className="flex justify-center gap-2 pt-1">
                      <button onClick={() => setLinkOpen(true)} className="rounded-[4px] bg-accent px-4 py-2 text-sm font-bold text-white hover:bg-accent-hover">Paste a link</button>
                      <button onClick={() => navigate('/settings?tab=sources')} className={toolBtn}>Sources</button>
                      <button onClick={openInBrowser} className={toolBtn}>Search in browser</button>
                    </div>
                  </div>
                </div>
              )}

              {activeSkip && (
                <button onClick={handleSkip}
                  className="absolute bottom-16 right-6 z-30 rounded-[4px] border border-white/40 bg-black/70 px-5 py-2.5 text-sm font-bold uppercase tracking-wide text-white backdrop-blur-sm hover:bg-accent hover:border-accent">
                  {skipLabel} ›
                </button>
              )}
              {countdown != null && hasNext && (
                <div className="absolute bottom-16 right-6 z-40 w-80 rounded-card border border-border bg-bg-1/95 p-4 shadow-2xl backdrop-blur">
                  <p className="text-xs font-bold uppercase tracking-wide text-text-3">Next episode in {countdown}s</p>
                  <p className="mt-1 truncate text-sm font-semibold text-text-1">
                    E{epNum + 1}{epMeta.get(epNum + 1)?.title ? ` - ${epMeta.get(epNum + 1)!.title}` : ''}
                  </p>
                  <div className="mt-2 h-1 overflow-hidden rounded-full bg-bg-2">
                    <div className="h-full bg-accent transition-all duration-1000 ease-linear" style={{ width: `${((COUNTDOWN - countdown) / COUNTDOWN) * 100}%` }} />
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button onClick={() => { setCountdown(null); navigateEp(epNum + 1) }}
                      className="flex-1 rounded-[4px] bg-accent px-3 py-2 text-sm font-bold uppercase text-white hover:bg-accent-hover">▶ Play now</button>
                    <button onClick={() => { countdownCancelledRef.current = true; setCountdown(null) }}
                      className="rounded-[4px] border border-border px-3 py-2 text-sm font-semibold text-text-2 hover:bg-bg-2">Cancel</button>
                  </div>
                </div>
              )}
              {stillWatching && hasNext && (
                <div className="absolute bottom-16 right-6 z-40 w-80 rounded-card border border-border bg-bg-1/95 p-4 shadow-2xl backdrop-blur">
                  <p className="text-sm font-bold text-text-1">Still watching?</p>
                  <p className="mt-1 text-xs text-text-3">{STILL_WATCHING_AFTER} episodes played in a row, so autoplay is waiting for you.</p>
                  <div className="mt-3 flex gap-2">
                    <button onClick={() => { setStillWatching(false); navigateEp(epNum + 1) }}
                      className="flex-1 rounded-[4px] bg-accent px-3 py-2 text-sm font-bold uppercase text-white hover:bg-accent-hover">▶ Keep watching</button>
                    <button onClick={() => setStillWatching(false)}
                      className="rounded-[4px] border border-border px-3 py-2 text-sm font-semibold text-text-2 hover:bg-bg-2">Stop</button>
                  </div>
                </div>
              )}
              {resumedFrom != null && (
                <div className="absolute left-4 top-4 z-30 flex items-center gap-2 rounded-[4px] bg-black/75 px-3 py-2 text-sm text-white backdrop-blur">
                  Resumed from {fmtTime(resumedFrom)}
                  <button onClick={() => { const wid = wcId(); if (wid != null) window.api.stream.player(wid, { type: 'seek', time: 0 }).catch(() => {}); setResumedFrom(null) }}
                    className="rounded bg-white/15 px-2 py-0.5 text-xs font-semibold hover:bg-accent">Start over</button>
                  <button onClick={() => setResumedFrom(null)} className="px-1 text-white/60 hover:text-white">✕</button>
                </div>
              )}
              {nearEnd && !activeSkip && hasNext && countdown == null && !stillWatching && (
                <button onClick={() => navigateEp(epNum + 1)}
                  className="absolute bottom-16 right-6 z-30 rounded-[4px] bg-accent px-5 py-2.5 text-sm font-bold uppercase tracking-wide text-white shadow-lg hover:bg-accent-hover">
                  Next episode ›
                </button>
              )}
            </div>

            {notice && (
              <div className="rounded-[4px] border border-yellow-500/20 bg-yellow-500/10 px-3 py-2 text-sm text-yellow-300">{notice}</div>
            )}
            {result?.isSearch && result.url && !onEpisodePage && !loading && (
              <div className="rounded-[4px] border border-accent/20 bg-accent/10 px-3 py-2 text-sm text-accent">
                Couldn't match this show automatically on {result.providerName}. Click it in the results above — future episodes will load automatically.
              </div>
            )}

            {/* Title block */}
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <button onClick={() => navigate(-1)} title="Back (Esc)" className="flex h-7 w-7 items-center justify-center rounded-full bg-bg-1 text-text-2 hover:bg-bg-2 hover:text-text-1">←</button>
                  <button onClick={() => navigate(`/anime/${id}`)} title="Open the show's page" className="text-sm font-bold uppercase tracking-wide text-accent hover:text-accent-hover">
                    {anime ? displayTitle(anime) : (titleEn ?? title)}
                  </button>
                </div>
                <h1 className="mt-1 font-display text-2xl font-bold text-text-1">
                  E{epNum}{currentMeta?.title ? ` - ${currentMeta.title}` : ''}
                </h1>
                <p className="mt-1 text-sm text-text-3">
                  {[total ? `Episode ${epNum} of ${total}` : `Episode ${epNum}`, episodeTag(currentMeta),
                    currentMeta?.airAt ? `Aired ${new Date(currentMeta.airAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` : null,
                    anime?.duration ? `${anime.duration} min` : null, result?.origin ? `via ${new URL(result.origin).hostname}` : null,
                    player?.height ? `${player.height}p` : null, player && player.rate !== 1 ? `${player.rate}x` : null].filter(Boolean).join(' · ')}
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {epNum > 1 && <button onClick={() => navigateEp(epNum - 1)} className={toolBtn} title={`E${epNum - 1}${epMeta.get(epNum - 1)?.title ? ` - ${epMeta.get(epNum - 1)!.title}` : ''} (P)`}>‹ Prev</button>}
                {hasNext && <button onClick={() => navigateEp(epNum + 1)} className={`${toolBtn} max-w-[280px] truncate`} title="Next episode (N)">Next: E{epNum + 1}{epMeta.get(epNum + 1)?.title ? ` - ${epMeta.get(epNum + 1)!.title}` : ''} ›</button>}
              </div>
            </div>

            {/* Controls */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Source */}
              <div className="relative">
                <button onClick={() => setSourceMenu(v => !v)} disabled={resolving} className={toolBtn}>
                  {resolving ? 'Finding source…' : result?.origin ? `Source: ${new URL(result.origin).hostname}` : 'No source'} ▾
                </button>
                {sourceMenu && (
                  <div className="absolute left-0 z-40 mt-1 w-64 rounded-card border border-border bg-bg-1 p-1 shadow-2xl">
                    {providers.length === 0 && <div className="px-3 py-2 text-xs text-text-3">No sources configured</div>}
                    {providers.map(p => (
                      <button key={p.id} disabled={!p.available}
                        title="Use this source for this show from now on"
                        onClick={() => { setSourceMenu(false); excludedRef.current = []; switchesRef.current = 0; if (id) setShowPrefs(Number(id), { providerId: p.id }); resolve({ providerId: p.id }) }}
                        className={`w-full rounded px-3 py-2 text-left text-sm hover:bg-bg-2 disabled:opacity-40 ${p.id === result?.providerId ? 'text-accent' : 'text-text-2'}`}>
                        {p.name} {!p.available && <span className="text-xs">(no safe domain)</span>}
                      </button>
                    ))}
                    {result?.origin && (
                      <button onClick={() => { setSourceMenu(false); failover('skipped by user') }}
                        className="mt-1 w-full rounded border-t border-border px-3 py-2 text-left text-xs text-text-3 hover:bg-bg-2">
                        Try next mirror
                      </button>
                    )}
                    <button onClick={() => { setSourceMenu(false); setLinkOpen(true) }}
                      className="w-full rounded px-3 py-2 text-left text-xs text-accent hover:bg-bg-2">
                      Paste a link from another site…
                    </button>
                  </div>
                )}
              </div>

              <button onClick={markWatched} disabled={watchMarked} className={`${toolBtn} ${watchMarked ? '!text-status-completed' : ''}`}>
                {watchMarked ? '✓ Watched' : 'Mark watched'}
              </button>
              <button onClick={toggleTheater} className={`${toolBtn} hidden lg:block ${theater ? '!border-accent !text-accent' : ''}`} title="Wide player, episodes underneath (T)">{theater ? '▭ Theater on' : '▭ Theater'}</button>
              <button onClick={toggleVideoOnly} className={`${toolBtn} ${videoOnly ? '!border-accent !text-accent' : ''}`} title="Hide the site's page around the video (V)">{videoOnly ? '▣ Video only on' : '▣ Video only'}</button>
              <button onClick={toggleFullscreen} className={toolBtn} title="Fullscreen the video (also the ⛶ button on the video itself)">{isFullscreen || videoFs ? 'Exit fullscreen' : '⛶ Fullscreen'}</button>
              <button onClick={openInBrowser} className={toolBtn} title="Open this episode's page in your normal browser">Open in browser</button>
              {/* Less-used controls */}
              <div className="relative">
                <button onClick={() => setMoreMenu(v => !v)} className={`${toolBtn} ${sleep.mode !== 'off' ? '!border-accent !text-accent' : ''}`}
                  title={sleep.mode !== 'off' ? 'Sleep timer is on' : undefined}>
                  {sleep.mode === 'time' ? `☾ ${fmtTime(sleepLeft ?? 0)} · ` : sleep.mode === 'episode' ? '☾ End of episode · ' : ''}More ▾
                </button>
                {moreMenu && (
                  <div className="absolute left-0 z-40 mt-1 w-64 rounded-card border border-border bg-bg-1 p-1 shadow-2xl">
                    <button onClick={() => savePrefs({ ...prefsRef.current, autoplay: !prefs.autoplay })} className={menuRow}
                      title={`Counts down ${COUNTDOWN} seconds at the end, then plays the next episode`}>
                      Autoplay next episode <span className={`text-xs font-semibold ${prefs.autoplay ? 'text-accent' : 'text-text-3'}`}>{prefs.autoplay ? 'On' : 'Off'}</span></button>
                    <button onClick={() => savePrefs({ ...prefsRef.current, autoSkip: !prefs.autoSkip })} className={menuRow}
                      title="Skips openings, recaps and endings when their times are known">
                      Auto-skip intro &amp; outro <span className={`text-xs font-semibold ${prefs.autoSkip ? 'text-accent' : 'text-text-3'}`}>{prefs.autoSkip ? 'On' : 'Off'}</span></button>
                    <div className="my-1 border-t border-border" />
                    <button onClick={() => { setMoreMenu(false); togglePip() }} className={menuRow}>Picture-in-picture <span className="text-xs text-text-3">I</span></button>
                    <button onClick={() => { setMoreMenu(false); takeScreenshot() }} className={menuRow}>Screenshot this frame <span className="text-xs text-text-3">C</span></button>
                    <div className="my-1 border-t border-border" />
                    <p className="px-3 pb-1 pt-1.5 text-[11px] font-bold uppercase tracking-wide text-text-3">
                      Sleep timer{sleep.mode === 'time' && sleepLeft != null ? ` · ${fmtTime(sleepLeft)} left` : ''}
                    </p>
                    {SLEEP_CHOICES.map(c => (
                      <button key={c} onClick={() => { setMoreMenu(false); chooseSleep(c) }}
                        className={`${menuRow} ${c === sleepChoice ? '!text-accent' : ''}`}>{sleepChoiceLabel(c)}{c === sleepChoice && <span className="text-xs">✓</span>}</button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {linkOpen && (
              <div className="space-y-2 rounded-card border border-accent/30 bg-accent/5 p-3">
                <p className="text-sm text-text-2">
                  Found this episode (or show) on another site? Paste the link. It's safety-checked first, then played here,
                  and Home Media learns the site so future episodes load automatically.
                </p>
                <div className="flex gap-2">
                  <input autoFocus value={linkValue} onChange={e => setLinkValue(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') submitLink(); if (e.key === 'Escape') { e.stopPropagation(); setLinkOpen(false) } }}
                    placeholder="https://…"
                    className="flex-1 rounded-[4px] border border-border bg-bg-0 px-3 py-1.5 text-sm text-text-1 outline-none placeholder:text-text-3/50 focus:border-accent" />
                  <button onClick={submitLink} disabled={linkBusy || !linkValue.trim()}
                    className="rounded-[4px] bg-accent px-4 py-1.5 text-sm font-bold text-white hover:bg-accent-hover disabled:opacity-50">
                    {linkBusy ? 'Checking…' : 'Check & play'}
                  </button>
                  <button onClick={() => setLinkOpen(false)} className={toolBtn}>Cancel</button>
                </div>
              </div>
            )}

            {(currentMeta?.overview || anime?.synopsis) && (
              <div className="max-w-4xl">
                <p className="mb-1 text-xs font-bold uppercase tracking-wide text-text-3">{currentMeta?.overview ? 'This episode' : 'About the show'}</p>
                <p className="text-sm leading-relaxed text-text-2 line-clamp-4">{stripHtml(currentMeta?.overview || anime?.synopsis)}</p>
              </div>
            )}
            <details className="text-xs text-text-3">
              <summary className="cursor-pointer select-none hover:text-text-1">Keyboard shortcuts</summary>
              <div className="mt-2 grid max-w-xl grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
                {[['F', 'Fullscreen'], ['T', 'Theater mode'], ['V', 'Video only'], ['I', 'Picture-in-picture'], ['C', 'Screenshot'], ['S', 'Skip intro / outro'], ['N', 'Next episode'], ['P', 'Previous episode'], ['[  ]', 'Slower / faster'], ['Esc', 'Back'], ['⏯ ⏭ ⏮', 'Media keys: play/pause, next, previous'], ['⚙', 'Speed & quality (on the video)']].map(([k, label]) => (
                  <span key={k} className="flex items-center gap-2"><kbd className="min-w-[28px] rounded border border-border bg-bg-1 px-1.5 py-0.5 text-center font-mono text-[11px] text-text-2">{k}</kbd>{label}</span>
                ))}
              </div>
            </details>
          </div>

          {/* ---------- Up Next ---------- */}
          <aside className={`min-w-0 ${theater ? '' : 'lg:sticky lg:top-5 lg:max-h-[calc(100vh-100px)] lg:self-start'}`}>
            <div className="flex h-full flex-col rounded-card border border-border bg-bg-1">
              <div className="flex items-center gap-3 border-b border-border px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold uppercase tracking-wide text-text-3">Episodes</p>
                  <p className="truncate text-sm font-semibold text-text-1">{Math.max(progress, 0)} of {total ?? upNextCount} watched</p>
                  <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-bg-2">
                    <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.min(100, (progress / Math.max(1, total ?? upNextCount)) * 100)}%` }} />
                  </div>
                </div>
                <AudioToggle value={audio ?? 'sub'} onChange={a => changeAudio(a)} />
              </div>
              <div ref={upNextRef} className={theater ? 'grid grid-cols-1 gap-1 p-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4' : 'flex-1 space-y-1 overflow-y-auto p-2 lg:max-h-[calc(100vh-190px)]'}>
                {Array.from({ length: Math.min(upNextCount, epNum + 40) - Math.max(1, epNum - 10) + 1 }, (_, i) => Math.max(1, epNum - 10) + i).map(n => {
                  const meta = epMeta.get(n)
                  const tag = episodeTag(meta)
                  return (
                    <div key={n} data-current={n === epNum ? 'true' : undefined}>
                      <EpisodeCard layout="row" episode={n} episodeTitle={meta?.title}
                        thumbnail={meta?.thumbnail} fallback={anime?.banner_url ?? anime?.cover_url}
                        current={n === epNum} watched={n <= progress || watchedSet.has(n)}
                        tag={tag}
                        onClick={() => n !== epNum && navigateEp(n)} />
                    </div>
                  )
                })}
              </div>
            </div>
          </aside>
        </div>
      </div>
    </div>
  )
}

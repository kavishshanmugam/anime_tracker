// The home-server player: plays the user's own file from Jellyfin in a plain <video>.
// The stream address comes from the main process without any key in it (the key is added to the request there).
// Two kinds of stream: the file as it is (seeking works as usual) or one converted by the server, which cannot be
// seeked in — a seek asks the server for a new stream from that position, and `offset` is where the stream began.
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import type { Anime, PlayFail, PlayInfo } from '@/types'
import TopNav from '@/components/TopNav'
import { announceCompleted } from '@/components/FinishedModal'
import { airedFromMeta, airedKnown, getEpisodeMeta, nextIsOut, type EpisodeMeta } from '@/lib/episodes'
import { completionTotal, isAnime, mediaTypeOf } from '@/lib/media'
import { latestAired, type ScheduleRow } from '@/lib/upnext'
import { STARTED_AFTER, isWatched, resumeDone, retryConverted } from '@/lib/player'
import { playCaps } from '@/lib/server'
import { recordStarted, recordWatched } from '@/lib/progress'
import { useToast } from '@/hooks/useToast'
import { clearResume, fmtTime, getResume, loadResume, setResume } from '@/lib/resume'
import { displayTitle } from '@/lib/title'
import { DEFAULT_TRACK_PREFS, TRACK_PREFS_KEY, chooseTracks, langCode, parseTrackPrefs, type TrackPrefs } from '@/lib/tracks'
import { missingFileRoute, watchPath } from '@/lib/watch'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]
const FAILED: PlayFail = { ok: false, reason: 'error', message: 'Could not ask the home server' }
const btn = 'rounded-[4px] border border-border bg-bg-1 px-3 py-1.5 text-xs font-semibold text-text-2 hover:bg-bg-2 hover:text-text-1 disabled:opacity-50'
const ctl = 'rounded px-2 py-1 text-sm text-white hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent'
const pick = 'rounded bg-black/60 px-1 py-1 text-xs text-white'

export default function Play() {
  const { id, ep } = useParams<{ id: string; ep: string }>()
  const navigate = useNavigate()
  const { toast } = useToast()
  const animeId = Number(id), epNum = Number(ep) || 1

  const [anime, setAnime] = useState<Anime | null>(null)
  const [info, setInfo] = useState<PlayInfo | PlayFail | null>(null) // null = asking
  const [busy, setBusy] = useState(false) // a new stream is being asked for (seek in a converted stream, audio change)
  const [time, setTime] = useState(0)
  const [length, setLength] = useState(0)
  const [buffered, setBuffered] = useState(0)
  const [paused, setPaused] = useState(true)
  const [ended, setEnded] = useState(false)
  const [volume, setVolume] = useState(1)
  const [muted, setMuted] = useState(false)
  const [rate, setRate] = useState(1)
  const [fullscreen, setFullscreen] = useState(false)
  const [scrub, setScrub] = useState<number | null>(null) // the seek bar while it is being dragged
  const [sub, setSub] = useState<number | null>(null)
  const [subUrl, setSubUrl] = useState<string | null>(null)
  const [watched, setWatched] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [aired, setAired] = useState<number | null>(null) // episodes that are out; null = not known (yet), 0 = none

  const video = useRef<HTMLVideoElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const live = useRef<PlayInfo | null>(null) // the stream that is playing (for reports after the state moved on)
  const animeRef = useRef<Anime | null>(null)
  const gen = useRef(0) // answers for an episode the page has left are dropped
  const pos = useRef(0)
  const started = useRef(false)
  const watchedRef = useRef(false)
  const startedMark = useRef(false) // "started watching" was recorded for this episode
  const lastSave = useRef(0)
  const asking = useRef(false) // a stream has been asked for and not answered yet
  const firstOpen = useRef(true) // no stream of this episode has played yet
  const pending = useRef<{ to: number; timer: ReturnType<typeof setTimeout> } | null>(null) // a seek in a converted stream, waiting for the keys to settle
  const audio = useRef<number | null>(null) // an audio track picked by hand
  const convert = useRef(false) // the file as it is did not play: only converted streams from now on
  const prefs = useRef({ volume: 1, muted: false, rate: 1 })
  const trackPrefs = useRef<TrackPrefs>(DEFAULT_TRACK_PREFS) // Settings → Playback: audio language and subtitles (movies / TV)
  // Languages picked by hand in this player: kept for the rest of this title (every episode), not for others.
  const manual = useRef<{ id: number; audio?: string | null; sub?: string | null }>({ id: 0 })

  const report = useCallback((kind: 'start' | 'progress' | 'stop') => {
    const i = live.current
    if (!i || (kind !== 'start' && !started.current)) return
    window.api.play.report(kind, { itemId: i.itemId, sourceId: i.sourceId, playSessionId: i.playSessionId, position: pos.current, paused: video.current?.paused ?? true, mode: i.mode, watched: watchedRef.current }).catch(() => {})
    if (kind === 'stop') started.current = false
  }, [])

  /** Ask the main process for a stream. `seek`: from that second (also how a converted stream is seeked). */
  const open = useCallback(async (seek?: number) => {
    const mine = ++gen.current, old = live.current
    // From here until the answer the old <video> is still on the page while its stream is being ended on the server:
    // whatever it fires (an error, "ended") is about the stream that is going away and is ignored.
    asking.current = true
    report('stop') // ends the server's conversion of the stream being replaced
    if (old) setBusy(true)
    await loadResume()
    const r = await window.api.play.open(animeId, epNum, {
      caps: await playCaps(), resume: getResume(animeId, epNum) ?? null, ...(seek != null ? { seek } : {}), ...(convert.current ? { convert: true } : {}),
      ...(old ? { itemId: old.itemId } : {}), ...(audio.current != null && old ? { audio: audio.current, sourceId: old.sourceId } : {}),
    }).catch(() => FAILED)
    if (mine !== gen.current) return
    asking.current = false
    // The series is on the server but this file is not: an anime goes on to the streaming player, a movie / TV show back to its page.
    const away = !r.ok && animeRef.current ? missingFileRoute(animeRef.current, epNum, r.reason, r.message) : null
    if (away) { toast(away.message); navigate(away.to, { replace: true }); return }
    live.current = r.ok ? r : null
    if (r.ok) { pos.current = r.start; setTime(r.start); setLength(r.duration); setEnded(false) }
    // The subtitles (and, for a movie / TV show, the audio language) once per episode, not again when the stream is
    // replaced (a seek, another audio track). Anime: the file's defaults, as before. A movie / TV show: chooseTracks —
    // the original language and "English when the audio isn't English" by default (Settings → Playback).
    let switchTo: number | null = null
    if (r.ok && firstOpen.current) {
      firstOpen.current = false
      const a = animeRef.current
      if (a && !isAnime(a)) {
        const own = manual.current.id === a.id ? manual.current : {}
        const pick = chooseTracks({ audio: r.audio, subtitles: r.subtitles, current: r.audioIndex }, a.original_language, trackPrefs.current, own)
        setSub(pick.subtitle); switchTo = pick.audio
      } else setSub(r.subtitles.find(s => s.default)?.index ?? null)
    }
    setInfo(r); setBusy(false)
    // The original-language track is not the file's first: the server is asked for a stream with it (as a pick by hand would).
    if (switchTo != null && r.ok) { audio.current = switchTo; open(r.start) }
  }, [animeId, epNum, report]) // eslint-disable-line react-hooks/exhaustive-deps

  // A new title / episode: everything starts over. Leaving reports "stopped" (which also ends a conversion).
  useEffect(() => {
    if (!window.api) return
    live.current = null; animeRef.current = null; started.current = false; startedMark.current = false; watchedRef.current = false; audio.current = null; convert.current = false; lastSave.current = 0; asking.current = false; firstOpen.current = true
    setAnime(null); setInfo(null); setBusy(false); setWatched(false); setNotice(null); setSub(null); setEnded(false); setTime(0); setLength(0); setBuffered(0)
    const mine = ++gen.current
    if (manual.current.id !== animeId) manual.current = { id: animeId }
    Promise.all([window.api.db.getAnime(animeId), window.api.db.getAppState(TRACK_PREFS_KEY).catch(() => null)]).then(([a, saved]) => {
      if (mine !== gen.current) return
      if (!a) { setInfo({ ok: false, reason: 'error', message: 'Could not load this title.' }); return }
      trackPrefs.current = parseTrackPrefs(saved)
      animeRef.current = a; setAnime(a)
      open()
    }, () => { if (mine === gen.current) setInfo(FAILED) })
    // Closing the window: one last "stopped" (best effort — the app may be gone before it is sent).
    const onClose = () => report('stop')
    window.addEventListener('beforeunload', onClose)
    return () => {
      window.removeEventListener('beforeunload', onClose)
      if (pending.current) { clearTimeout(pending.current.timer); pending.current = null }
      gen.current++; report('stop'); live.current = null
    }
  }, [animeId, epNum]) // eslint-disable-line react-hooks/exhaustive-deps

  const ok = info?.ok ? info : null
  const offset = ok?.mode === 'transcode' ? ok.start : 0

  /** Watched: the same path as the streaming player (history, progress, status, the "finished" prompt), then Jellyfin's own played mark. */
  const markWatched = useCallback(async () => {
    const a = animeRef.current, i = live.current
    if (!a || watchedRef.current) return
    watchedRef.current = true; setWatched(true)
    try {
      const update = await recordWatched(a.id, epNum, 'in-app · home server', completionTotal(a))
      if (update?.my_status === 'completed') { setNotice('Completed — marked as Completed in your lists'); announceCompleted(a.id) }
    } catch { /* non-fatal */ }
    if (i) window.api.play.played(i.itemId).catch(() => {})
  }, [epNum])

  const onTime = () => {
    const v = video.current
    // An element that is being replaced still fires with the old stream's times (and the old offset): not counted.
    if (!v || !live.current || asking.current || v.getAttribute('src') !== live.current.url) return
    const t = offset + v.currentTime, d = length || (Number.isFinite(v.duration) ? offset + v.duration : 0)
    pos.current = t; setTime(t)
    if (!length && d) setLength(d)
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime && v.currentTime <= v.buffered.end(i)) setBuffered(offset + v.buffered.end(i))
    if (!d) return
    // The same numbers as the streaming player: Watching after 20 s of play, watched at 85 %, the saved position dropped at 92 %.
    if (!v.paused && v.currentTime > 0 && t > STARTED_AFTER && !startedMark.current) {
      startedMark.current = true
      recordStarted(animeId).then(changed => { if (changed) setNotice('Added to Watching') }, () => {})
    }
    if (isWatched(t, d)) markWatched()
    if (resumeDone(t, d)) clearResume(animeId, epNum)
    // Home Media's own position, every ~5 s of playback.
    else if (!v.paused && Math.abs(t - lastSave.current) >= 5) { lastSave.current = t; setResume(animeId, epNum, t, d) }
  }

  // Progress to Jellyfin every ~10 s while playing.
  useEffect(() => {
    const t = setInterval(() => { if (video.current && !video.current.paused) report('progress') }, 10_000)
    return () => clearInterval(t)
  }, [report])

  const seekTo = useCallback((to: number) => {
    const v = video.current, i = live.current
    if (!v || !i) return
    const t = Math.max(0, Math.min(to, (length || to) - 1))
    if (i.mode === 'direct') { v.currentTime = t; return }
    // A converted stream is asked for again from the new position: once, when the key presses have stopped coming
    // (a held arrow key would otherwise start a conversion per repeat). The target adds up meanwhile (seekFrom).
    if (pending.current) clearTimeout(pending.current.timer)
    setScrub(t)
    pending.current = { to: t, timer: setTimeout(() => { pending.current = null; setScrub(null); open(t) }, 300) }
  }, [length, open])
  /** Where a relative seek counts from: the position already asked for, else where playback is. */
  const seekFrom = () => pending.current?.to ?? pos.current

  const toggle = useCallback(() => { const v = video.current; if (v) v.paused ? v.play().catch(() => {}) : v.pause() }, [])
  const toggleFs = useCallback(() => { document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : box.current?.requestFullscreen().catch(() => {}) }, [])
  const setVol = (n: number) => { const v = video.current; if (v) { v.volume = Math.max(0, Math.min(1, n)); v.muted = false } }
  const toggleMute = useCallback(() => { const v = video.current; if (v) v.muted = !v.muted }, [])

  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onFs)
    return () => { document.removeEventListener('fullscreenchange', onFs); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}) }
  }, [])

  // Keys: space, arrows, f, m. Not while a control of the page has the focus (it handles its own keys).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || !live.current) return
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON' || tag === 'A') return
      const v = video.current
      if (e.key === ' ' || e.key === 'Enter') toggle() // Enter: a remote's OK button
      else if (e.key === 'ArrowLeft') seekTo(seekFrom() - 10)
      else if (e.key === 'ArrowRight') seekTo(seekFrom() + 10)
      else if (e.key === 'ArrowUp') setVol((v?.volume ?? 1) + 0.1)
      else if (e.key === 'ArrowDown') setVol((v?.volume ?? 1) - 0.1)
      else if (e.key.toLowerCase() === 'f') toggleFs()
      else if (e.key.toLowerCase() === 'm') toggleMute()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggle, seekTo, toggleFs, toggleMute])

  // The chosen text subtitles, fetched by the main process and shown from a local blob (so no key and no cross-origin track).
  const subKey = ok && sub != null ? `${ok.itemId}:${ok.sourceId}:${sub}:${offset}` : null
  useEffect(() => {
    const i = live.current
    if (!subKey || !i || sub == null) { setSubUrl(null); return }
    let on = true, url: string | null = null
    window.api.play.subtitle(i.itemId, i.sourceId, sub, offset).then(vtt => {
      if (!on) return
      if (!vtt) { setNotice('Could not load those subtitles'); setSubUrl(null); return }
      url = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }))
      setSubUrl(url)
    }, () => {})
    // The track is taken off the page before its address is given back, so a remounted <track> never points at a revoked one.
    return () => { on = false; setSubUrl(null); if (url) URL.revokeObjectURL(url) }
  }, [subKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // How many episodes are out, by the title page's rule (airedCount, through airedKnown), so Next never offers an episode that has not aired.
  useEffect(() => {
    setAired(null)
    if (!anime || !window.api || mediaTypeOf(anime) === 'movie') return
    let on = true
    const meta: Promise<Map<number, EpisodeMeta>> = isAnime(anime) ? getEpisodeMeta(anime.anilist_id)
      : window.api.tmdb.episodes(anime.id).then(list => new Map(list.map(e => [e.number, { number: e.number, title: e.title, thumbnail: e.thumbnail, airAt: e.airAt }])))
    const rows = window.api.db.getAiringSchedule(new Date(Date.now() - 400 * 86_400_000).toISOString(), new Date(Date.now() + 120 * 86_400_000).toISOString(), true)
    Promise.all([meta.catch(() => new Map<number, EpisodeMeta>()), rows.catch(() => [])]).then(([m, all]) => {
      if (on) setAired(airedKnown(anime, airedFromMeta(m), latestAired(anime as any, (all as ScheduleRow[]).filter(r => r.anime_id === anime.id), Date.now())))
    })
    return () => { on = false }
  }, [anime]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 8000)
    return () => clearTimeout(t)
  }, [notice])

  const onError = () => {
    const i = live.current
    if (!i || asking.current) return // nothing playing, or the stream that failed is the one being replaced
    // The file's own picture did not play here after all (as it is, or copied into a stream): ask the server to convert it, once.
    if (retryConverted(i, convert.current)) { convert.current = true; open(pos.current); return }
    report('stop') // the server's session and conversion are ended before the stream is given up
    live.current = null
    setInfo({ ok: false, reason: 'unsupported', message: "This file needs a format this player can't handle", itemId: i.itemId })
  }

  // A keyboard's / remote's media keys reach the page through the Media Session (play / pause act on the <video> by
  // themselves): next / previous track go to the next / previous episode where there is one.
  const canNext = !!anime && mediaTypeOf(anime) !== 'movie' && nextIsOut(epNum, aired, anime.episodes_total ?? null)
  const canPrev = !!anime && mediaTypeOf(anime) !== 'movie' && epNum > 1
  useEffect(() => {
    const ms = navigator.mediaSession
    if (!ms) return
    const set = (action: MediaSessionAction, fn: (() => void) | null) => { try { ms.setActionHandler(action, fn) } catch { /* not supported */ } }
    set('nexttrack', canNext ? () => navigate(`/play/${animeId}/${epNum + 1}`) : null)
    set('previoustrack', canPrev ? () => navigate(`/play/${animeId}/${epNum - 1}`) : null)
    return () => { set('nexttrack', null); set('previoustrack', null) }
  }, [canNext, canPrev, animeId, epNum]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!window.api) return <div className="p-8 text-text-2">Playback needs the desktop app.</div>

  const kind = mediaTypeOf(anime), movie = kind === 'movie'
  const total = anime?.episodes_total ?? null
  const hasNext = !movie && nextIsOut(epNum, aired, total), hasPrev = !movie && epNum > 1
  const goEp = (n: number) => navigate(`/play/${animeId}/${n}`)
  const shown = scrub ?? time
  const sitesLink = anime && isAnime(anime) ? watchPath(anime, epNum, false) : null
  const fail = info && !info.ok ? info : null

  return (
    <div data-theme="dark" className="flex h-screen flex-col overflow-hidden bg-bg-0">
      <TopNav />
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[1800px] space-y-4 px-4 py-5 lg:px-8">
          <div ref={box} className="group relative mx-auto aspect-video w-full max-w-[calc((100vh-190px)*16/9)] overflow-hidden rounded-[6px] bg-black shadow-2xl">
            {ok && (
              <video ref={video} key={ok.url} src={ok.url} autoPlay className="absolute inset-0 h-full w-full" onClick={toggle} onDoubleClick={toggleFs}
                onLoadedMetadata={e => {
                  const v = e.currentTarget
                  v.volume = prefs.current.volume; v.muted = prefs.current.muted; v.playbackRate = prefs.current.rate
                  if (ok.mode === 'direct' && ok.start > 0) v.currentTime = ok.start
                }}
                onTimeUpdate={onTime} onProgress={onTime}
                onPlaying={() => { setPaused(false); setEnded(false); if (!started.current) { started.current = true; report('start') } }}
                onPause={() => { setPaused(true); report('progress') }}
                // A converted stream that stops early (the server gave up) has "ended" too: only the real end counts as watched.
                onEnded={() => { if (asking.current) return; setEnded(true); if (live.current?.mode === 'direct' || isWatched(pos.current, length)) markWatched() }}
                onVolumeChange={e => { const v = e.currentTarget; prefs.current.volume = v.volume; prefs.current.muted = v.muted; setVolume(v.volume); setMuted(v.muted) }}
                onRateChange={e => { prefs.current.rate = e.currentTarget.playbackRate; setRate(e.currentTarget.playbackRate) }}
                onError={onError}>
                {subUrl && <track key={subUrl} kind="subtitles" src={subUrl} default />}
              </video>
            )}
            {(!info || busy) && (
              <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-black/60" role="status">
                <div className="h-10 w-10 animate-spin rounded-full border-4 border-accent/30 border-t-accent" />
                <div className="text-sm font-semibold text-text-1">{busy ? 'Asking the server for the stream…' : 'Finding the file on your home server…'}</div>
              </div>
            )}
            {fail && (
              <div className="absolute inset-0 flex items-center justify-center p-6">
                <div className="max-w-md space-y-3 rounded-card bg-bg-1/90 p-6 text-center shadow-2xl" role="alert">
                  <p className="font-display text-lg font-bold text-text-1">{fail.reason === 'unsupported' ? "Can't play this file here" : fail.reason === 'absent' || fail.reason === 'unmatched' ? 'Not found on your home server' : 'Could not start playback'}</p>
                  <p className="text-sm text-text-3">{fail.message}</p>
                  <div className="flex flex-wrap justify-center gap-2 pt-1">
                    {fail.itemId && <button onClick={() => window.api.play.openWeb(fail.itemId!).catch(() => {})} className="rounded-[4px] bg-accent px-4 py-2 text-sm font-bold text-white hover:bg-accent-hover">Open in Jellyfin</button>}
                    {sitesLink && <button onClick={() => navigate(sitesLink, { replace: true })} className={btn}>Play from sites instead</button>}
                    {(fail.reason === 'not-set' || fail.reason === 'no-user') && <button onClick={() => navigate('/settings?tab=server')} className={btn}>Home server settings</button>}
                    <button onClick={() => navigate(`/anime/${animeId}`, { replace: true })} className={btn}>Back to the title page</button>
                  </div>
                </div>
              </div>
            )}
            {ok && (ended || (length > 0 && length - time < 30)) && hasNext && (
              <button onClick={() => goEp(epNum + 1)} className="absolute bottom-20 right-6 z-30 rounded-[4px] bg-accent px-5 py-2.5 text-sm font-bold uppercase tracking-wide text-white shadow-lg hover:bg-accent-hover">Next episode ›</button>
            )}
            {ok && (
              <div className={`absolute inset-x-0 bottom-0 z-20 space-y-1 bg-gradient-to-t from-black/90 to-transparent px-3 pb-2 pt-8 transition-opacity focus-within:opacity-100 group-hover:opacity-100 ${paused ? 'opacity-100' : 'opacity-0'}`}>
                <div className="relative h-4">
                  <div className="absolute inset-x-0 top-1.5 h-1 rounded-full bg-white/20" />
                  <div className="absolute left-0 top-1.5 h-1 rounded-full bg-white/40" style={{ width: `${length ? Math.min(100, buffered / length * 100) : 0}%` }} />
                  <div className="absolute left-0 top-1.5 h-1 rounded-full bg-accent" style={{ width: `${length ? Math.min(100, shown / length * 100) : 0}%` }} />
                  <input type="range" aria-label="Position" min={0} max={Math.max(1, Math.floor(length))} step={1} value={Math.floor(shown)} disabled={!length}
                    aria-valuetext={`${fmtTime(shown)} of ${fmtTime(length)}`}
                    onChange={e => setScrub(Number(e.target.value))}
                    onPointerUp={() => { if (scrub != null) { setScrub(null); seekTo(scrub) } }}
                    onKeyUp={() => { if (scrub != null) { setScrub(null); seekTo(scrub) } }}
                    onBlur={() => setScrub(null)}
                    className="absolute inset-0 h-4 w-full cursor-pointer opacity-0 focus-visible:opacity-40" />
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <button onClick={toggle} aria-label={paused ? 'Play' : 'Pause'} className={ctl}>{paused ? '▶' : '❚❚'}</button>
                  {hasPrev && <button onClick={() => goEp(epNum - 1)} aria-label="Previous episode" className={ctl}>⏮</button>}
                  {hasNext && <button onClick={() => goEp(epNum + 1)} aria-label="Next episode" className={ctl}>⏭</button>}
                  <span className="px-2 font-mono text-xs text-white">{fmtTime(shown)} / {length ? fmtTime(length) : '–'}</span>
                  <button onClick={toggleMute} aria-pressed={muted} className={ctl}>{muted ? 'Unmute' : 'Mute'}</button>
                  <input type="range" aria-label="Volume" min={0} max={1} step={0.05} value={muted ? 0 : volume} onChange={e => setVol(Number(e.target.value))} className="w-20 accent-accent" />
                  <span className="flex-1" />
                  {ok.audio.length > 1 && (
                    <select aria-label="Audio track" value={ok.audioIndex ?? ''} className={pick}
                      onChange={e => {
                        audio.current = Number(e.target.value)
                        manual.current.audio = langCode(ok.audio.find(a => a.index === audio.current)?.lang) ?? `#${audio.current}` // untagged: by position
                        open(pos.current)
                      }}>
                      {ok.audio.map(a => <option key={a.index} value={a.index}>{a.label}</option>)}
                    </select>
                  )}
                  {ok.subtitles.length > 0 && (
                    <select aria-label="Subtitles" value={sub ?? ''} className={pick} onChange={e => {
                      const n = e.target.value === '' ? null : Number(e.target.value)
                      setSub(n)
                      manual.current.sub = n === null ? 'off' : langCode(ok.subtitles.find(s => s.index === n)?.lang) ?? `#${n}`
                    }}>
                      <option value="">Subtitles off</option>
                      {ok.subtitles.map(s => <option key={s.index} value={s.index}>{s.label}</option>)}
                    </select>
                  )}
                  <select aria-label="Speed" value={rate} onChange={e => { if (video.current) video.current.playbackRate = Number(e.target.value) }} className={pick}>
                    {SPEEDS.map(s => <option key={s} value={s}>{s}×</option>)}
                  </select>
                  <button onClick={toggleFs} aria-label={fullscreen ? 'Leave full screen' : 'Full screen'} className={ctl}>⛶</button>
                </div>
              </div>
            )}
          </div>

          {notice && <div className="rounded-[4px] border border-status-onhold/30 bg-status-onhold/10 px-3 py-2 text-sm text-text-1" role="status">{notice}</div>}

          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="truncate font-display text-xl font-bold text-text-1">{anime ? displayTitle(anime) : ' '}</h1>
              <p className="text-sm text-text-3">
                {movie ? 'Movie' : `Episode ${epNum}`}{ok ? ` · ${ok.name} · from your home server` : ''}
                {ok?.mode === 'transcode' ? ' · converted by the server (moving to another position restarts the stream)' : ''}
              </p>
              {ok?.converting && (ok.converting.video
                ? <p role="status" className="text-xs font-semibold text-status-onhold">This file is being converted on your server{ok.converting.why ? ` (${ok.converting.why} does not play on this PC)` : ''} — it may stutter on a slow machine. “Open in Jellyfin” plays it in Jellyfin's own player instead.</p>
                : <p className="text-xs text-text-3">The picture is sent as it is; only {ok.converting.why || 'the sound'} is converted, which is light work for the server.</p>)}
              {!!ok?.imageSubs &&<p className="text-xs text-text-3">{ok.imageSubs} picture-based subtitle {ok.imageSubs === 1 ? 'track' : 'tracks'} cannot be shown here (burn-in is not supported yet).</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {ok && <button onClick={markWatched} disabled={watched} className={btn}>{watched ? '✓ Watched' : '✓ Mark watched'}</button>}
              {ok && <button onClick={() => window.api.play.openWeb(ok.itemId).catch(() => {})} className={btn}>Open in Jellyfin</button>}
              {sitesLink && <button onClick={() => navigate(sitesLink)} className={btn}>Play from sites instead</button>}
              <button onClick={() => navigate(`/anime/${animeId}`)} className={btn}>Title page</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

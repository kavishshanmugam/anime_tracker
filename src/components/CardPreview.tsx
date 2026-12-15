import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { animeFacts, trailerEmbed } from '../../electron/trailer'
import { gqlRaw } from '@/lib/anilist'

// The pop-out card (Netflix-style): after a moment of hover / keyboard focus on a poster, a bigger card opens above the
// row in a layer of its own (not clipped by the row), with the backdrop — after a moment, the title's trailer, muted —
// title, facts, synopsis and the buttons. One at a time; closes on leaving it, focus moving on, Escape or scrolling.

export const HOVER_MS = 500, FOCUS_MS = 800, CLIP_MS = 1500
const YT = 'https://www.youtube-nocookie.com'
/**
 * Settings → Playback → Play trailer previews (on unless switched off): `trailers` in app_state's player_prefs, with the
 * other playback settings (backups carry it). Read once; Settings sets it here too when it is changed.
 */
let trailers = true
Promise.resolve(window.api?.db.getAppState('player_prefs')).then(v => { try { trailers = JSON.parse(v ?? '{}')?.trailers !== false } catch { /* */ } }, () => {})
export const trailersOn = () => trailers
export const setTrailersOn = (on: boolean) => { trailers = on }

type Facts = Awaited<ReturnType<typeof window.api.tmdb.preview>>
const facts = new Map<string, Promise<Facts>>() // per session; the main process also caches TMDB's answers
export type PreviewOf = { type: 'movie' | 'tv'; tmdbId: number } | { type: 'anime'; anilistId: number }
/** A row → what the pop-out asks about: TMDB for movies / shows, AniList for anime. */
export const previewOf = (m: { media_type?: string | null; tmdb_id?: number | null; anilist_id?: number | null }): PreviewOf | undefined =>
  (m.media_type === 'movie' || m.media_type === 'tv') && m.tmdb_id ? { type: m.media_type, tmdbId: m.tmdb_id }
    : m.anilist_id ? { type: 'anime', anilistId: m.anilist_id } : undefined
export const animePreview = (anilistId: number): PreviewOf => ({ type: 'anime', anilistId })
const ANIME_FACTS = 'query ($id: Int) { Media(id: $id, type: ANIME) { trailer { id site } seasonYear meanScore episodes genres } }'
const factsOf = (p: PreviewOf) => {
  const k = p.type === 'anime' ? `anime-${p.anilistId}` : `${p.type}-${p.tmdbId}`
  if (!facts.has(k)) facts.set(k, (p.type === 'anime'
    ? gqlRaw(ANIME_FACTS, { id: p.anilistId }).then(d => animeFacts(d?.Media))
    : Promise.resolve(window.api?.tmdb.preview(p.type, p.tmdbId))).catch(() => null))
  return facts.get(k)!
}

/** Where the card goes: 1.5× the poster's width, centred on it, kept inside the window. */
export function placeCard(rect: { left: number; top: number; width: number; height: number }, win: { width: number; height: number }) {
  const width = Math.round(Math.max(rect.width * 1.5, 280)), height = Math.round(width * 9 / 16 + 230), m = 8
  const left = Math.min(Math.max(m, rect.left + rect.width / 2 - width / 2), win.width - width - m)
  const top = Math.min(Math.max(m, rect.top + rect.height / 2 - height / 2), win.height - height - m)
  return { left: Math.max(m, left), top: Math.max(m, top), width }
}

export interface PreviewProps {
  anchor: RefObject<HTMLElement>
  by: 'mouse' | 'focus'
  onClose: () => void
  title: string
  image: string | null
  meta: string[]
  synopsis: string
  of?: PreviewOf
  actions: ReactNode
  /** The pop-out's own element (so the card can tell "moved into the pop-out" from "left"). */
  popRef: RefObject<HTMLDivElement>
}

export default function CardPreview({ anchor, by, onClose, title, image, meta, synopsis, of, actions, popRef }: PreviewProps) {
  const [pos, setPos] = useState(() => place())
  const [info, setInfo] = useState<Facts>(null)
  const [clip, setClip] = useState(false)
  const [muted, setMuted] = useState(true)
  const [live, setLive] = useState(false) // the player answered: the trailer shows (a blocked or failed embed never does; the backdrop stays)
  const frame = useRef<HTMLIFrameElement>(null)
  function place() {
    const r = anchor.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: 0, height: 0 }
    return placeCard(r, { width: window.innerWidth, height: window.innerHeight })
  }

  useEffect(() => {
    let live = true
    if (of) factsOf(of).then(f => { if (live) setInfo(f) })
    const t = trailersOn() ? setTimeout(() => setClip(true), CLIP_MS) : undefined
    return () => { live = false; clearTimeout(t) }
  }, [of && JSON.stringify(of)]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // Keyboard / TV: the card sits over its poster, so the arrows' spatial guess can't tell them apart — Down from
      // the poster goes into the card's buttons, Left / Right move along them, Up goes back to the poster.
      const inPop = popRef.current?.contains(document.activeElement)
      const buttons = [...popRef.current?.querySelectorAll<HTMLElement>('button') ?? []] // the sound button first, then the actions
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
      const to = e.key === 'ArrowDown' && document.activeElement === anchor.current ? popRef.current?.querySelector<HTMLElement>('[data-actions] button')
        : e.key === 'ArrowUp' && inPop ? anchor.current
        : step && inPop ? buttons[buttons.indexOf(document.activeElement as HTMLElement) + step] ?? document.activeElement as HTMLElement : null
      if (to) { e.preventDefault(); e.stopImmediatePropagation(); to.focus({ preventScroll: true }); return }
      if (e.key !== 'Escape') return
      e.preventDefault(); e.stopImmediatePropagation() // the card closes; the page does not go back
      const inside = popRef.current?.contains(document.activeElement)
      onClose()
      if (inside) anchor.current?.focus({ preventScroll: true })
    }
    // A page scroll: a hover card closes; a keyboard one (TV mode scrolls the focus into view) follows its poster.
    const scroll = () => { if (by === 'mouse') onClose(); else setPos(place()) }
    window.addEventListener('keydown', key, true)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', onClose)
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('scroll', scroll, true); window.removeEventListener('resize', onClose) }
  }, [by]) // eslint-disable-line react-hooks/exhaustive-deps

  const trailer = clip && info?.trailer ? info.trailer : null
  useEffect(() => {
    setLive(false)
    const heard = (e: MessageEvent) => { if (e.origin === YT && e.source === frame.current?.contentWindow) setLive(true) }
    window.addEventListener('message', heard)
    return () => window.removeEventListener('message', heard)
  }, [trailer])
  // The iframe API's commands (enablejsapi=1 in the embed address): unmute / mute without reloading the video.
  const sound = (on: boolean) => {
    setMuted(!on)
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func: on ? 'unMute' : 'mute', args: [] }), YT)
  }
  // year · rating · runtime / seasons · genres, from TMDB for every TMDB title; the card's own line otherwise (anime, or until it arrives).
  const line = info ? [info.year, info.rating, info.length, ...info.genres].filter(Boolean) as string[] : meta.filter(Boolean)

  // Opened by the keyboard / remote it covers its poster, and with it the poster's focus ring: the card carries the ring (ring-4).
  return createPortal(
    <div ref={popRef} data-card-preview role="group" aria-label={`${title} — preview`}
      style={{ left: pos.left, top: pos.top, width: pos.width }}
      onMouseLeave={e => { if (by === 'mouse' && !anchor.current?.contains(e.relatedTarget as Node)) onClose() }}
      onBlur={e => { const to = e.relatedTarget as Node | null; if (!popRef.current?.contains(to) && !anchor.current?.contains(to)) onClose() }}
      className={`fixed z-[60] overflow-hidden rounded-xl bg-bg-1 shadow-[0_18px_50px_rgba(0,0,0,.6)] animate-[preview-in_.18s_ease-out] ${by === 'focus' ? 'ring-4 ring-accent' : 'ring-1 ring-white/10'}`}>
      <div data-theme="dark" className="relative aspect-video w-full overflow-hidden bg-black">
        {image && <img src={image} alt="" className={`h-full w-full object-cover transition-opacity duration-700 ${live ? 'opacity-0' : ''}`} />}
        {trailer && (
          // Muted, looping, no controls; not clickable (the card's buttons stay the way in). Removed when the card closes.
          <iframe ref={frame} src={trailerEmbed(trailer)} title={`${title} trailer`} allow="autoplay; encrypted-media"
            sandbox="allow-scripts allow-same-origin allow-presentation"
            // The iframe API speaks once told someone is listening; its first message reveals the video.
            onLoad={() => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening' }), YT)}
            className={`pointer-events-none absolute inset-0 h-full w-full scale-[1.35] transition-opacity duration-700 ${live ? '' : 'opacity-0'}`} />
        )}
        <div className="absolute inset-x-0 bottom-0 h-1/3 bg-gradient-to-t from-bg-1 to-transparent" />
        {trailer && live && (
          <button onClick={() => sound(muted)} aria-label={muted ? 'Turn the trailer sound on' : 'Mute the trailer'} aria-pressed={!muted}
            className="absolute bottom-2 right-2 flex h-8 w-8 items-center justify-center rounded-full border border-white/40 bg-black/50 text-sm text-white hover:bg-black/75">
            {muted ? '🔇' : '🔊'}
          </button>
        )}
      </div>
      {/* min-h: the card keeps its size while TMDB's facts arrive (no jump under the pointer). */}
      <div className="min-h-[9.5rem] space-y-2 p-3">
        <div data-actions className="flex flex-wrap items-center gap-1.5">{actions}</div>
        <p className="font-display text-base font-bold leading-tight text-text-1">{title}</p>
        {line.length > 0 && <p className="text-xs text-text-3">{line.join(' · ')}</p>}
        {synopsis && <p className="line-clamp-3 text-xs leading-relaxed text-text-2">{synopsis}</p>}
      </div>
    </div>,
    document.body,
  )
}

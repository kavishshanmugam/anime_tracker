import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import CardPreview, { FOCUS_MS, HOVER_MS, type PreviewOf } from './CardPreview'
import type { DubStatus } from '@/lib/dubs'

export interface PosterCardProps {
  title: string
  cover: string | null
  /** Wide artwork across the top of the pop-out card (hover / focus). */
  backdrop?: string | null
  /** Small line under the title, e.g. "Sub | Dub" or "Ep 5/12". */
  subtitle?: ReactNode
  /** Shown on hover. */
  synopsis?: string | null
  meta?: string[]
  badge?: ReactNode
  /** A file of it is on the home server: the "On your server" mark. */
  onServer?: boolean
  accent?: string | null
  /** 0..1 progress bar along the poster bottom. */
  progress?: number
  onClick?: () => void
  onPlay?: () => void
  onBookmark?: () => void
  bookmarked?: boolean
  /** The My List toggle is working (adding / removing): disabled. */
  bookmarkBusy?: boolean
  /** ✓ Seen: marks it watched (Completed); on a seen title it takes the mark off. */
  onSeen?: () => void
  /** Already seen: a ✓ Seen mark on the poster, which is dimmed. */
  seen?: boolean
  width?: string
  /** English dub availability → DUB chip. */
  dub?: DubStatus
  /** A TMDB title: the pop-out card asks for its runtime / seasons and trailer. */
  preview?: PreviewOf
}

const strip = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
/** TMDB backdrops come at w1280; the card needs far less. */
const small = (url: string) => url.replace('/t/p/w1280/', '/t/p/w780/')
/** The poster arrived: fade it in and stop the shimmer behind it. */
const shown = (e: { currentTarget: HTMLImageElement }) => { e.currentTarget.classList.remove('opacity-0'); e.currentTarget.parentElement?.classList.remove('skeleton-shimmer') }

/** The one pop-out open in the whole app (opening another closes it). */
let closeOpen: (() => void) | null = null

/**
 * Poster card: 2:3 art that fades in over a shimmer and lifts on hover / focus. After a moment of hover (or keyboard /
 * TV focus) the pop-out card opens above the row (CardPreview): backdrop or trailer, title, facts, synopsis, Play,
 * + My List, ✓ Seen, More info. Enter on the card (TV mode included) opens the title page.
 */
export default function PosterCard({
  title, cover, backdrop, subtitle, synopsis, meta, badge, onServer, accent, progress, onClick, onPlay, onBookmark, bookmarked, bookmarkBusy, onSeen, seen, width, dub, preview,
}: PosterCardProps) {
  const card = useRef<HTMLDivElement>(null), pop = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState<null | 'mouse' | 'focus'>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const close = useCallback(() => { clearTimeout(timer.current); setOpen(null); if (closeOpen === close) closeOpen = null }, [])
  const soon = (by: 'mouse' | 'focus') => {
    clearTimeout(timer.current)
    timer.current = setTimeout(() => {
      if (!card.current?.isConnected) return
      if (closeOpen !== close) closeOpen?.()
      closeOpen = close
      setOpen(by)
    }, by === 'mouse' ? HOVER_MS : FOCUS_MS)
  }
  useEffect(() => close, [close])
  const inside = (n: EventTarget | null) => !!n && n instanceof Node && (!!pop.current?.contains(n) || !!card.current?.contains(n))
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation() // the pop-out is a portal: its clicks would reach the card

  const actions = (<>
    {onPlay && (
      <button onClick={onPlay} title="Play" aria-label={`Play ${title}`} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-hover">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4v16l13-8z" /></svg>
      </button>
    )}
    {onBookmark && (
      // My List toggle: "+" adds (and asks the home server for it), "✓" removes.
      <button onClick={onBookmark} disabled={bookmarkBusy} aria-busy={!!bookmarkBusy} title={bookmarked ? 'In My List — remove' : 'Add to My List'} aria-label={bookmarked ? `Remove ${title} from My List` : `Add ${title} to My List`} aria-pressed={!!bookmarked}
        className={`flex h-9 items-center gap-1 rounded-full border px-3 text-xs font-bold disabled:opacity-50 ${bookmarked ? 'border-accent text-accent' : 'border-text-3 text-text-2 hover:text-text-1'}`}>
        {bookmarked ? '✓' : '+'} My List
      </button>
    )}
    {onSeen && (
      // Seen = Completed: leaves the suggestion rows and goes to My List → Watched.
      <button onClick={onSeen} disabled={bookmarkBusy} title={seen ? 'Seen — click to take the mark off' : 'Mark as seen (it leaves the suggestions and goes to My List → Watched)'}
        aria-label={seen ? `${title}: seen — take the mark off` : `Mark ${title} as seen`} aria-pressed={!!seen}
        className={`flex h-9 items-center rounded-full border px-2.5 text-xs font-bold disabled:opacity-50 ${seen ? 'border-status-completed text-status-completed' : 'border-text-3 text-text-2 hover:text-text-1'}`}>
        ✓ Seen
      </button>
    )}
    {onClick && (
      <button onClick={() => { close(); onClick() }} title="More info" aria-label={`More info about ${title}`}
        className="ml-auto flex h-9 w-9 items-center justify-center rounded-full border border-text-3 text-text-2 hover:text-text-1">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 9l6 6 6-6" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
    )}
  </>)

  return (
    // Focusable (Tab, or TV mode's arrows) and opened with Enter like a link.
    <div ref={card} className={`group/card relative shrink-0 cursor-pointer focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${width ?? 'w-full'}`}
      onClick={onClick} tabIndex={onClick ? 0 : undefined} role={onClick ? 'link' : undefined} aria-label={onClick ? title : undefined}
      onMouseEnter={() => soon('mouse')}
      onMouseLeave={e => { if (!inside(e.relatedTarget)) close() }}
      onFocus={e => { if (e.target === e.currentTarget && e.currentTarget.matches(':focus-visible')) soon('focus') }}
      onBlur={e => { if (!inside(e.relatedTarget)) close() }}
      onKeyDown={onClick ? e => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); close(); onClick() } } : undefined}>
      <div data-theme="dark" className="skeleton-shimmer relative aspect-[2/3] overflow-hidden rounded-[10px] bg-bg-2 shadow-[0_4px_14px_rgba(0,0,0,.25)] ring-1 ring-white/5 transition-[transform,box-shadow] duration-300 ease-out group-hover/card:z-10 group-hover/card:-translate-y-1 group-hover/card:scale-[1.04] group-hover/card:shadow-[0_14px_34px_rgba(0,0,0,.55)] group-hover/card:ring-accent/60 group-focus-visible/card:-translate-y-1 group-focus-visible/card:scale-[1.04] group-focus-visible/card:ring-accent/60">
        {cover ? (
          <img src={cover} alt={title} loading="lazy" onLoad={shown} onError={shown}
            className={`h-full w-full object-cover opacity-0 transition-opacity duration-500 ${seen ? '[filter:brightness(.55)_saturate(.6)]' : ''}`} />
        ) : (
          <div className="flex h-full items-center justify-center bg-gradient-to-br from-bg-2 to-bg-1 p-3 text-center text-sm text-text-3">{title}</div>
        )}
        {badge && <div className="absolute left-2 top-2">{badge}</div>}
        {seen && (
          <span title="You have seen this" className="absolute bottom-2 right-2 rounded-full bg-status-completed px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-black">✓ Seen</span>
        )}
        {onServer && (
          <span title="On your home server" className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-white ring-1 ring-white/20 backdrop-blur-sm">
            <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" className="text-accent" aria-hidden="true"><path d="M7 4v16l13-8z" /></svg>On server
          </span>
        )}
        {(dub === 'complete' || dub === 'ongoing') && (
          <span title={dub === 'complete' ? 'English dub — complete' : 'English dub — still being released'}
            className={`absolute bottom-2 left-2 rounded px-1.5 py-0.5 text-[10px] font-black tracking-wide text-black ${dub === 'complete' ? 'bg-status-completed' : 'bg-status-onhold'}`}>
            DUB{dub === 'ongoing' ? ' …' : ''}
          </span>
        )}
        {progress != null && progress > 0 && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-black/60">
            <div className="h-full bg-accent" style={{ width: `${Math.min(100, progress * 100)}%`, backgroundColor: accent ?? undefined }} />
          </div>
        )}
      </div>
      <p className="mt-2 text-sm font-semibold leading-snug text-text-1 line-clamp-2 group-hover/card:text-accent group-focus-visible/card:text-accent">{title}</p>
      {subtitle && <div className="mt-0.5 text-xs text-text-3">{subtitle}</div>}
      {open && (
        <div onClick={stop}>
          <CardPreview anchor={card} popRef={pop} by={open} onClose={close} title={title} image={backdrop ? small(backdrop) : cover}
            meta={meta ?? []} synopsis={synopsis ? strip(synopsis) : ''} of={preview} actions={actions} />
        </div>
      )}
    </div>
  )
}

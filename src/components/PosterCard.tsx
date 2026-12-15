import type { ReactNode } from 'react'
import type { DubStatus } from '@/lib/dubs'

export interface PosterCardProps {
  title: string
  cover: string | null
  /** Small line under the title, e.g. "Sub | Dub" or "Ep 5/12". */
  subtitle?: ReactNode
  /** Shown on hover. */
  synopsis?: string | null
  meta?: string[]
  badge?: ReactNode
  accent?: string | null
  /** 0..1 progress bar along the poster bottom. */
  progress?: number
  onClick?: () => void
  onPlay?: () => void
  onBookmark?: () => void
  bookmarked?: boolean
  /** The My List toggle is working (adding / removing): disabled. */
  bookmarkBusy?: boolean
  width?: string
  /** English dub availability → DUB chip. */
  dub?: DubStatus
}

const strip = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

/** Crunchyroll-style poster: 2:3 art, details revealed on hover. */
export default function PosterCard({
  title, cover, subtitle, synopsis, meta, badge, accent, progress, onClick, onPlay, onBookmark, bookmarked, bookmarkBusy, width, dub,
}: PosterCardProps) {
  return (
    // Focusable (Tab, or TV mode's arrows) and opened with Enter like a link; focus shows the same details as hover.
    <div className={`group/card relative shrink-0 cursor-pointer focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${width ?? 'w-full'}`}
      onClick={onClick} tabIndex={onClick ? 0 : undefined} role={onClick ? 'link' : undefined} aria-label={onClick ? title : undefined}
      onKeyDown={onClick ? e => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); onClick() } } : undefined}>
      <div data-theme="dark" className="relative aspect-[2/3] overflow-hidden rounded-[6px] bg-bg-2">
        {cover ? (
          <img src={cover} alt={title} loading="lazy" className="h-full w-full object-cover transition-transform duration-300 group-hover/card:scale-105" />
        ) : (
          <div className="flex h-full items-center justify-center p-3 text-center text-sm text-text-3">{title}</div>
        )}
        {badge && <div className="absolute left-2 top-2">{badge}</div>}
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

        {/* Hover details */}
        <div className="absolute inset-0 flex flex-col bg-bg-0/95 p-3 opacity-0 transition-opacity duration-200 group-hover/card:opacity-100 group-focus-visible/card:opacity-100 group-has-[:focus-visible]/card:opacity-100">
          <p className="font-display text-sm font-bold leading-tight text-text-1 line-clamp-3">{title}</p>
          {meta && meta.length > 0 && <p className="mt-1 text-[11px] text-text-3">{meta.filter(Boolean).join(' · ')}</p>}
          {synopsis && <p className="mt-2 flex-1 overflow-hidden text-xs leading-relaxed text-text-2 line-clamp-[8]">{strip(synopsis)}</p>}
          {!synopsis && <div className="flex-1" />}
          <div className="mt-2 flex items-center gap-2" onClick={e => e.stopPropagation()}>
            {onPlay && (
              <button onClick={onPlay} title="Play" className="flex h-9 w-9 items-center justify-center rounded-full bg-accent text-white hover:bg-accent-hover">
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
          </div>
        </div>
      </div>
      <p className="mt-2 text-sm font-semibold leading-snug text-text-1 line-clamp-2 group-hover/card:text-accent group-focus-visible/card:text-accent group-has-[:focus-visible]/card:text-accent">{title}</p>
      {subtitle && <div className="mt-0.5 text-xs text-text-3">{subtitle}</div>}
    </div>
  )
}

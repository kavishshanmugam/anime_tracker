import { useEffect, useState, type ReactNode } from 'react'
import { stripHtml } from '@/lib/watch'

export interface HeroSlide {
  key: string
  title: string
  banner: string | null
  cover: string | null
  synopsis: string | null
  meta: string[]
  /** e.g. "Continue · E5" / "Play". Without onPrimary, "More info" is the main button. */
  primaryLabel?: string
  onPrimary?: () => void
  onDetails: () => void
  onBookmark?: () => void
  bookmarked?: boolean
  bookmarkBusy?: boolean
  tag?: ReactNode
}

const ROTATE_MS = 9000
const play = <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4v16l13-8z" /></svg>
const info = <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 11v6M12 7.5v.5" strokeLinecap="round" /></svg>

/** Full-bleed rotating banner at the top of Home, Movies, TV and Anime: backdrop, title, synopsis, Play / + My List / More info. */
export default function HeroCarousel({ slides }: { slides: HeroSlide[] }) {
  const [i, setI] = useState(0)
  const [paused, setPaused] = useState(false)
  useEffect(() => { if (i >= slides.length) setI(0) }, [slides.length, i])
  useEffect(() => {
    if (paused || slides.length < 2) return
    const t = setTimeout(() => setI(n => (n + 1) % slides.length), ROTATE_MS)
    return () => clearTimeout(t)
  }, [i, paused, slides.length])

  // Reserve the hero's height while data loads so the page doesn't jump.
  if (!slides.length) return <div data-theme="dark" className="skeleton-shimmer h-[72vh] min-h-[29rem] max-h-[760px] w-full [.tv_&]:max-h-none" />
  const s = slides[Math.min(i, slides.length - 1)]
  const btn = 'flex h-12 items-center gap-2 rounded-lg px-6 text-sm font-bold tracking-wide transition-[transform,background-color] duration-150 hover:scale-[1.03] disabled:opacity-50'

  return (<>
    {/* min-h in rem: TV mode's bigger type gets a taller hero, so the title is not pushed up under the top bar. */}
    <div data-theme="dark" className="relative h-[72vh] min-h-[29rem] max-h-[760px] w-full overflow-hidden [.tv_&]:max-h-none"
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      {/* Art (cross-fade, with a slow push-in on the slide that is showing) */}
      {slides.map((sl, idx) => (
        <div key={sl.key} className={`absolute inset-0 transition-opacity duration-1000 ${idx === i ? 'opacity-100' : 'opacity-0'}`}>
          {sl.banner ? (
            <img src={sl.banner} alt="" className={`h-full w-full object-cover transition-transform ease-linear ${idx === i ? 'scale-[1.06] duration-[10000ms]' : 'scale-100 duration-0'}`} />
          ) : sl.cover ? (
            <img src={sl.cover} alt="" className="h-full w-full scale-110 object-cover blur-2xl opacity-60" />
          ) : <div className="h-full w-full bg-bg-1" />}
        </div>
      ))}
      {/* A faint accent glow from the corner ties the art to the app's colour (under the fades, so it melts into the page). */}
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_10%_90%,rgb(var(--accent)/0.22),transparent_55%)]" />
      <div className="absolute inset-0 bg-gradient-to-r from-bg-0 via-bg-0/60 to-transparent" />
      <div className="absolute inset-0 bg-gradient-to-t from-bg-0 via-bg-0/10 to-bg-0/50" />

      {/* Copy */}
      <div className="absolute inset-x-0 bottom-[16%] px-4 lg:px-10">
        <div key={s.key} className="max-w-xl animate-[fadein_.6s_ease]">
          {s.tag && <div className="mb-3">{s.tag}</div>}
          <h2 className="font-display text-4xl font-black leading-[1.05] tracking-tight text-white drop-shadow-[0_2px_12px_rgba(0,0,0,.6)] lg:text-6xl line-clamp-2">{s.title}</h2>
          {s.meta.some(Boolean) && <p className="mt-3 text-sm font-medium text-white/80">{s.meta.filter(Boolean).join(' · ')}</p>}
          {s.synopsis && <p className="mt-3 text-[15px] leading-relaxed text-white/75 line-clamp-3">{stripHtml(s.synopsis)}</p>}
          <div className="mt-6 flex flex-wrap items-center gap-3">
            {s.onPrimary && (
              <button onClick={s.onPrimary} className={`${btn} bg-accent text-white shadow-[0_6px_24px_rgb(var(--accent)/0.4)] hover:bg-accent-hover`}>
                {play}{s.primaryLabel ?? 'Play'}
              </button>
            )}
            {s.onBookmark && (
              <button onClick={s.onBookmark} disabled={s.bookmarkBusy} aria-busy={!!s.bookmarkBusy} title={s.bookmarked ? 'In My List — remove' : 'Add to My List'} aria-pressed={!!s.bookmarked}
                className={`${btn} bg-white/15 text-white ring-1 ring-white/25 backdrop-blur-md hover:bg-white/25 ${s.bookmarked ? 'ring-accent text-accent' : ''}`}>
                {s.bookmarked ? '✓ My List' : '+ My List'}
              </button>
            )}
            <button onClick={s.onDetails} className={`${btn} ${s.onPrimary ? 'bg-white/10 text-white/90 hover:bg-white/20' : 'bg-accent text-white hover:bg-accent-hover'}`}>
              {info}More info
            </button>
          </div>
        </div>
      </div>

      {/* Pager */}
      {slides.length > 1 && (
        <div className="absolute bottom-[22%] right-4 z-10 flex gap-2 lg:right-10">
          {slides.map((sl, idx) => (
            <button key={sl.key} onClick={() => setI(idx)} aria-label={`Slide ${idx + 1}`} tabIndex={-1}
              className={`h-1.5 rounded-full transition-all duration-300 ${idx === i ? 'w-8 bg-accent' : 'w-4 bg-white/30 hover:bg-white/60'}`} />
          ))}
        </div>
      )}
    </div>
    {/* Light theme: the hero stays dark, so its foot fades into the light page instead of ending on a hard edge
        (outside the dark subtree, so bg-0 is the page colour). */}
    <div aria-hidden className="pointer-events-none relative -mt-16 hidden h-16 bg-gradient-to-b from-transparent to-bg-0 [[data-theme=light]_&]:block" />
  </>)
}

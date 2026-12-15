import { useRef, useState, useEffect, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

/** Horizontal scrolling row with a title, optional "View all" link and paging arrows. */
export default function Shelf({ title, subtitle, viewAll, children }: {
  title: string
  subtitle?: string
  viewAll?: string
  children: ReactNode
}) {
  const navigate = useNavigate()
  const rowRef = useRef<HTMLDivElement>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)

  const update = () => {
    const el = rowRef.current
    if (!el) return
    setCanLeft(el.scrollLeft > 4)
    setCanRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4)
  }
  useEffect(() => {
    update()
    const el = rowRef.current
    if (!el) return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [children])

  const page = (dir: 1 | -1) => {
    const el = rowRef.current
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.9, behavior: 'smooth' })
  }
  // Paging arrows: a soft fade from the page edge with a round glass button; shown while the pointer is over the row.
  // tabIndex -1: TV mode's arrow keys scroll the row by moving the focus, so the arrows are for the mouse only.
  const arrow = 'absolute top-2 bottom-10 z-20 hidden w-14 items-center justify-center opacity-0 transition-opacity duration-200 group-hover/shelf:opacity-100 md:flex'
  const knob = 'flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-2xl text-white ring-1 ring-white/15 backdrop-blur-md transition-transform hover:scale-110 hover:bg-black/75'

  return (
    <section className="group/shelf relative">
      <div className="mb-1 flex items-end justify-between px-4 lg:px-10">
        <div>
          <h2 className="font-display text-xl font-bold tracking-tight text-text-1">{title}</h2>
          {subtitle && <p className="text-sm text-text-3">{subtitle}</p>}
        </div>
        {viewAll && (
          <button onClick={() => navigate(viewAll)} className="text-sm font-semibold uppercase tracking-wide text-text-3 hover:text-accent">
            View all ›
          </button>
        )}
      </div>
      <div className="relative">
        {canLeft && (
          <button onClick={() => page(-1)} aria-label="Previous" tabIndex={-1}
            className={`${arrow} left-0 bg-gradient-to-r from-bg-0/90 to-transparent`}><span className={knob}>‹</span></button>
        )}
        {/* Vertical padding: room for a card to lift and grow on hover without the row clipping it. */}
        <div ref={rowRef} onScroll={update}
          className="flex gap-4 overflow-x-auto scroll-smooth px-4 pb-3 pt-3 lg:px-10 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {children}
        </div>
        {canRight && (
          <button onClick={() => page(1)} aria-label="Next" tabIndex={-1}
            className={`${arrow} right-0 bg-gradient-to-l from-bg-0/90 to-transparent`}><span className={knob}>›</span></button>
        )}
      </div>
    </section>
  )
}

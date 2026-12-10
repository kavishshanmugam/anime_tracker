// TV mode's keys, for the whole app (mounted once in App): F9 switches TV mode on / off; while it is on, arrows move
// the focus (nextFocus), Enter activates, Back / Backspace goes back, and a new page puts the focus on its content.
import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useToast } from '@/hooks/useToast'
import { dirOf, isBackKey, nextFocus, setTvMode, tvMode, type Dir } from '@/lib/tv'

let fsChangedAt = -1e9 // when the page last entered / left full screen (performance.now)
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex], video[controls]'

/** An open modal (the command palette, a dialog with aria-modal): the focus stays inside it. The last one is on top. */
const modal = () => document.querySelector<HTMLElement>('[data-command-palette]')
  ?? [...document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], [role="alertdialog"][aria-modal="true"]')].pop() ?? null

/** Focusable, enabled, on the page (not hidden, not zero-sized), within a screen of the visible part; inside an open modal. */
// ponytail: one getBoundingClientRect per focusable per key press (fine for a few thousand); the ±1 screen bound
// keeps long lists cheap to score. A spatial index if a page ever has tens of thousands.
function focusables(): HTMLElement[] {
  const root = modal() ?? document, h = window.innerHeight
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(el => {
    if (el.tabIndex < 0 || (el as HTMLButtonElement).disabled || el.closest('[inert], [aria-hidden="true"]')) return false
    const r = el.getBoundingClientRect()
    return r.width > 0 && r.height > 0 && r.bottom > -h && r.top < 2 * h && getComputedStyle(el).visibility !== 'hidden'
  })
}

/** The keys a focused control needs for itself: text fields keep left / right (and select / range up / down too). */
function ownsArrow(el: Element | null, dir: Dir): boolean {
  if (!el) return false
  const tag = el.tagName, type = (el as HTMLInputElement).type
  if (tag === 'TEXTAREA') return true
  if (tag === 'SELECT') return dir === 'up' || dir === 'down'
  if (tag === 'INPUT') return type === 'range' ? dir === 'left' || dir === 'right' : type !== 'checkbox' && type !== 'radio' && (dir === 'left' || dir === 'right')
  return false
}
const typing = (el: Element | null) => !!el && (el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button', 'submit'].includes((el as HTMLInputElement).type)))

function show(el: HTMLElement) {
  el.focus({ preventScroll: true })
  el.scrollIntoView({ block: 'center', inline: 'nearest' })
}

/** The first control of the page's own content (not the top bar); retried while the page loads in. */
function focusContent(): () => void {
  let tries = 0
  const t = setInterval(() => {
    const active = document.activeElement
    if ((active && active !== document.body) || ++tries > 30) { clearInterval(t); return }
    const el = document.querySelector('[data-tv-content]')?.querySelector<HTMLElement>(FOCUSABLE)
    const first = el && focusables().includes(el) ? el : focusables().find(x => x.closest('[data-tv-content]'))
    if (first) { clearInterval(t); first.focus({ preventScroll: true }) } // the page stays at its top
  }, 100)
  return () => clearInterval(t)
}

export function useTvNav() {
  const navigate = useNavigate()
  const location = useLocation()
  const { toast } = useToast()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F9' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        e.preventDefault()
        setTvMode(!tvMode())
        toast(tvMode() ? 'TV mode on — arrows move, Enter opens, Back goes back (F9 to switch off)' : 'TV mode off')
        return
      }
      if (!tvMode() || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return
      const path = location.pathname
      if (path.startsWith('/watch/')) return // the streaming player's page has its own keys
      const active = document.activeElement as HTMLElement | null
      const onPage = !active || active === document.body
      // The home-server player: with no control focused, arrows / Enter / Space are the player's (seek, volume, pause).
      const player = path.startsWith('/play/') && (onPage || active?.tagName === 'VIDEO')

      if (isBackKey(e.key)) {
        if (typing(active) && e.key !== 'Escape') return // Backspace deletes text
        if (e.key === 'Escape' && performance.now() - fsChangedAt < 300) return // Chromium used it to leave full screen
        // Escape on the normal pages is Layout's (it also checks the palette); here: Backspace / the remote's Back, and the player's page.
        if (e.key === 'Escape' && !path.startsWith('/play/')) return
        if (document.querySelector('[data-command-palette]')) return
        e.preventDefault()
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
        else navigate(-1)
        return
      }
      if (e.key === 'Enter' && active && !onPage && !player && !/^(BUTTON|A|INPUT|SELECT|TEXTAREA|SUMMARY)$/.test(active.tagName)) {
        e.preventDefault(); active.click() // a card or other [tabindex] element
        return
      }
      const dir = dirOf(e.key)
      if (!dir || player || ownsArrow(active, dir)) return
      const all = focusables()
      e.preventDefault()
      if (onPage || !all.includes(active!)) { const first = all.find(x => x.closest('[data-tv-content]')) ?? all[0]; if (first) show(first); return }
      const i = nextFocus(all.map(el => el.getBoundingClientRect()), active!.getBoundingClientRect(), dir)
      if (i >= 0) show(all[i])
      else if (path.startsWith('/play/')) active?.blur() // past the last control: the arrows are the player's again
    }
    // Enter on a checkbox / radio ticks it (a remote has no Space). Caught first (capture) and stopped there, so it
    // only ticks: no row, form or dialog around it also acts on the Enter.
    const onTick = (e: KeyboardEvent) => {
      const t = e.target as HTMLInputElement | null
      if (!tvMode() || e.key !== 'Enter' || t?.tagName !== 'INPUT' || (t.type !== 'checkbox' && t.type !== 'radio')) return
      e.preventDefault(); e.stopPropagation()
      if (!t.disabled) t.click()
    }
    const onFs = () => { fsChangedAt = performance.now() }
    window.addEventListener('keydown', onTick, true)
    window.addEventListener('keydown', onKey)
    document.addEventListener('fullscreenchange', onFs)
    return () => { window.removeEventListener('keydown', onTick, true); window.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', onFs) }
  }, [location.pathname, navigate, toast])

  // A new page: the focus goes to its content, so the first arrow press starts there (not in the top bar).
  // ponytail: Back does not bring the focus back to the card you came from; the page's first control gets it.
  useEffect(() => {
    if (!tvMode() || location.pathname.startsWith('/play/') || location.pathname.startsWith('/watch/')) return
    ;(document.activeElement as HTMLElement | null)?.blur?.()
    return focusContent()
  }, [location.key]) // eslint-disable-line react-hooks/exhaustive-deps
}

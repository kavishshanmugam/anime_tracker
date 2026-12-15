// TV mode: a PC on a TV, used from the sofa with a remote that sends arrows / Enter / Back, or a wireless keyboard.
// Bigger text (the root font size: everything sized in rem grows with it), a thick focus ring, and arrow keys that
// move the focus to the nearest control in that direction (nextFocus, tested in scripts/test-theme.ts).

export type Dir = 'up' | 'down' | 'left' | 'right'
export interface Box { left: number; top: number; right: number; bottom: number }

const KEYS: Record<string, Dir> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }
export const dirOf = (key: string): Dir | null => KEYS[key] ?? null
/** Keys a remote / keyboard sends for "back". */
export const isBackKey = (key: string) => key === 'Escape' || key === 'Backspace' || key === 'BrowserBack' || key === 'GoBack'

/**
 * The box to move to from `from` in `dir`, as an index into `boxes` (-1 = none). Only boxes whose centre lies beyond
 * `from` in that direction count. Left / right only move within the row (boxes that overlap `from` vertically).
 * Up / down go to the nearest row in that direction (boxes starting within one `from` height of the nearest one), so a
 * row of buttons off to the side (the hero's) is not skipped for something straight ahead further on. In that row,
 * boxes that overlap `from` horizontally come first, nearest edge first; otherwise the distance along the direction
 * plus twice the sideways distance decides.
 */
export function nextFocus(boxes: Box[], from: Box, dir: Dir): number {
  const cx = (b: Box) => (b.left + b.right) / 2, cy = (b: Box) => (b.top + b.bottom) / 2
  const horizontal = dir === 'left' || dir === 'right'
  let best = -1, bestScore = Infinity
  const alongOf = (b: Box) => Math.max(0, dir === 'right' ? b.left - from.right : dir === 'left' ? from.left - b.right : dir === 'down' ? b.top - from.bottom : from.top - b.bottom)
  const isAhead = (b: Box) => dir === 'right' ? cx(b) > cx(from) + 1 && b.left >= from.left + 1 : dir === 'left' ? cx(b) < cx(from) - 1 && b.right <= from.right - 1
    : dir === 'down' ? cy(b) > cy(from) + 1 && b.top >= from.top + 1 : cy(b) < cy(from) - 1 && b.bottom <= from.bottom - 1
  // Up / down: only the nearest row counts.
  let rowEnd = Infinity
  if (!horizontal) for (const b of boxes) if (b !== from && isAhead(b)) rowEnd = Math.min(rowEnd, alongOf(b) + (from.bottom - from.top))
  boxes.forEach((b, i) => {
    if (b === from || (b.left === from.left && b.top === from.top && b.right === from.right && b.bottom === from.bottom)) return
    if (!isAhead(b)) return
    const along = alongOf(b)
    if (along > rowEnd) return
    const overlap = horizontal ? Math.min(b.bottom, from.bottom) - Math.max(b.top, from.top) : Math.min(b.right, from.right) - Math.max(b.left, from.left)
    const side = horizontal ? Math.abs(cy(b) - cy(from)) : Math.abs(cx(b) - cx(from))
    if (overlap <= 0 && horizontal) return // left / right stay in the row: the end of a shelf does not jump to the top bar
    const score = overlap > 0 ? along + side / 1000 : 1_000_000 + along + 2 * side
    if (score < bestScore) { bestScore = score; best = i }
  })
  return best
}

// ---------------------------------------------------------------- the setting (renderer only)

const TV_KEY = 'tv_mode', START_KEY = 'tv_start'
const read = (k: string) => { try { return localStorage.getItem(k) === '1' } catch { return false } }
const write = (k: string, on: boolean) => { try { localStorage.setItem(k, on ? '1' : '0') } catch { /* private mode */ } }
/** Started with --tv (main adds ?tv=1 to the page address): TV mode for this run, without changing the saved choice. */
const launchedTv = () => { try { return new URLSearchParams(window.location.search).get('tv') === '1' } catch { return false } }

let on = false
export const tvMode = () => on
export const tvStart = () => read(START_KEY)
export function setTvStart(v: boolean) { write(START_KEY, v) }

/** Switch TV mode on / off (saved), and tell the page (the `tv` class on <html>, a 'tvmode' event for React). */
export function setTvMode(v: boolean, save = true) {
  on = v
  if (save) write(TV_KEY, v)
  document.documentElement.classList.toggle('tv', v)
  window.dispatchEvent(new Event('tvmode'))
}

/** Called once at start-up (main.tsx): saved choice, "Start in TV mode" or --tv; the last two also go full screen. */
export function initTvMode() {
  const start = tvStart() || launchedTv()
  setTvMode(read(TV_KEY) || start, false)
  if (start) window.api?.app.setFullscreen(true).catch(() => {})
}

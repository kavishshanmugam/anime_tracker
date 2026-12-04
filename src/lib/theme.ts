// Dark / light theme. PALETTES is the one source of the colour tokens: tailwind.config.ts turns it into CSS
// variables (dark on :root and on any [data-theme="dark"] subtree, light on :root[data-theme="light"]), and
// scripts/test-theme.ts checks its contrast. The choice lives in localStorage (like the other view preferences)
// so it can be applied before first paint — see the inline script in index.html, which mirrors resolveTheme().

export type Theme = 'dark' | 'light'
export type ThemePref = Theme | 'system'

export const THEME_KEY = 'theme'

export const PALETTES: Record<Theme, Record<string, string>> = {
  dark: {
    'bg-0': '#0F1113', 'bg-1': '#16191C', 'bg-2': '#1D2125', border: '#262B30',
    'text-1': '#ECEEF0', 'text-2': '#A2ACB4', 'text-3': '#6B767E',
    accent: '#7E7BF2', 'accent-hover': '#9492F5',
    'status-completed': '#4FD1A1', 'status-onhold': '#E0A46B', 'status-dropped': '#E06B6B',
  },
  light: {
    'bg-0': '#F4F5F7', 'bg-1': '#FFFFFF', 'bg-2': '#E9ECEF', border: '#D5DADF',
    'text-1': '#16191C', 'text-2': '#4A545C', 'text-3': '#667078',
    // Darker than the dark theme's so they pass AA as text on light surfaces and under white button labels.
    accent: '#5B57D6', 'accent-hover': '#4A46C4',
    'status-completed': '#0B6E4B', 'status-onhold': '#964C0C', 'status-dropped': '#BC3033',
  },
}

/** Anything unreadable → dark (the default, so existing installs look the same). */
export const parseTheme = (v: unknown): ThemePref => (v === 'light' || v === 'system' ? v : 'dark')

export const resolveTheme = (pref: ThemePref, systemLight: boolean): Theme =>
  pref === 'system' ? (systemLight ? 'light' : 'dark') : pref

/** '#16191C' → '22 25 28' (the form Tailwind's `rgb(var(--x) / <alpha-value>)` needs). */
export const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(' ')

/** WCAG 2 contrast ratio of two #RRGGBB colours. */
export function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = channels(hex).split(' ').map(n => { const c = Number(n) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

export function getThemePref(): ThemePref {
  try { return parseTheme(localStorage.getItem(THEME_KEY)) } catch { return 'dark' }
}

const systemLight = () => window.matchMedia('(prefers-color-scheme: light)')

export function applyTheme(pref: ThemePref = getThemePref()) {
  document.documentElement.dataset.theme = resolveTheme(pref, systemLight().matches)
}

export function setThemePref(pref: ThemePref) {
  try { localStorage.setItem(THEME_KEY, pref) } catch { /* private mode */ }
  applyTheme(pref)
  // Native title bar + window background follow; with 'system' the OS setting drives prefers-color-scheme again.
  window.api?.app.setTheme(pref).catch(() => {})
}

/** Called once at start-up (main.tsx). */
export function initTheme() {
  const pref = getThemePref()
  applyTheme(pref)
  window.api?.app.setTheme(pref).catch(() => {})
  systemLight().addEventListener('change', () => applyTheme()) // 'system' follows the OS live
}

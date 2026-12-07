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

export const ACCENT_KEY = 'accent'

/** Accent choices besides the default purple: [accent, hover] per theme. tailwind.config.ts emits them as
 *  [data-accent="<name>"] rules; scripts/test-theme.ts checks every pair for contrast.
 *  No red: it is the Dropped / destructive colour, and "watching" is drawn in the accent.
 *  ponytail: fixed presets, not a free colour picker - an arbitrary colour can't be guaranteed readable. */
export const ACCENTS: Record<string, Record<Theme, [string, string]>> = {
  blue: { dark: ['#4A90E8', '#6FA8EE'], light: ['#1D5FD1', '#174EB0'] },
  teal: { dark: ['#1C9E92', '#34B5A9'], light: ['#0B7A70', '#096459'] },
  green: { dark: ['#2FA36B', '#4BB884'], light: ['#18794E', '#136340'] },
  orange: { dark: ['#D9742A', '#E38D4E'], light: ['#AD4C0A', '#8F3F08'] },
  pink: { dark: ['#E0589F', '#E87AB4'], light: ['#C2297E', '#A3216A'] },
}

/** Stored accent name; anything unknown is the default purple. */
export const parseAccent = (v: unknown): string => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(ACCENTS, v) ? v : 'purple')

export function getAccent(): string {
  try { return parseAccent(localStorage.getItem(ACCENT_KEY)) } catch { return 'purple' }
}

export function applyAccent(name: string = getAccent()) {
  if (name === 'purple') delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = name
}

export function setAccent(name: string) {
  const accent = parseAccent(name)
  try { localStorage.setItem(ACCENT_KEY, accent) } catch { /* private mode */ }
  applyAccent(accent)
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
  const theme = resolveTheme(pref, systemLight().matches)
  document.documentElement.dataset.theme = theme
  window.api?.app.setTheme(theme).catch(() => {}) // window background only; the native title bar keeps following Windows
}

export function setThemePref(pref: ThemePref) {
  try { localStorage.setItem(THEME_KEY, pref) } catch { /* private mode */ }
  applyTheme(pref)
}

/** Called once at start-up (main.tsx). */
export function initTheme() {
  applyTheme()
  applyAccent()
  systemLight().addEventListener('change', () => applyTheme()) // 'system' follows the OS live
}

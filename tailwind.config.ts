import type { Config } from 'tailwindcss'
import plugin from 'tailwindcss/plugin'
import { ACCENTS, PALETTES, channels, type Theme } from './src/lib/theme'

// Colour tokens are CSS variables (space-separated channels, so `bg-bg-1/80` keeps working); values come from src/lib/theme.ts.
const token = (name: string) => `rgb(var(--${name}) / <alpha-value>)`
const vars = (theme: Theme) => Object.fromEntries(Object.entries(PALETTES[theme]).map(([k, hex]) => [`--${k}`, channels(hex)]))

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        bg: {
          0: token('bg-0'),
          1: token('bg-1'),
          2: token('bg-2'),
        },
        border: token('border'),
        text: {
          1: token('text-1'),
          2: token('text-2'),
          3: token('text-3'),
        },
        accent: {
          DEFAULT: token('accent'),
          hover: token('accent-hover'),
        },
        status: {
          watching: token('accent'),
          completed: token('status-completed'),
          planned: token('text-2'),
          'plan_to_watch': token('text-2'),
          onhold: token('status-onhold'),
          'on_hold': token('status-onhold'),
          dropped: token('status-dropped'),
        },
      },
      fontFamily: {
        display: ['"General Sans"', 'system-ui', '"Nirmala UI"', 'sans-serif'], // Nirmala UI (Windows 10/11): Tamil and other Indian scripts
        body: ['Geist', 'system-ui', '"Nirmala UI"', 'sans-serif'],
        mono: ['"Geist Mono"', 'ui-monospace', 'monospace'],
      },
      borderRadius: {
        card: '12px',
      },
    },
  },
  plugins: [
    plugin(({ addBase }) => addBase({
      // Dark is the default, and can be re-asserted on a subtree drawn over artwork / video (hero, posters, Watch page).
      ':root, [data-theme="dark"]': { ...vars('dark'), 'color-scheme': 'dark', color: 'rgb(var(--text-1))' },
      ':root[data-theme="light"]': { ...vars('light'), 'color-scheme': 'light' },
      // Chosen accent: dark shades on the root and on dark subtrees, light shades on a light root.
      ...Object.fromEntries(Object.entries(ACCENTS).flatMap(([name, a]) => (['dark', 'light'] as Theme[]).map(t => [
        t === 'dark' ? `:root[data-accent="${name}"], :root[data-accent="${name}"] [data-theme="dark"]` : `:root[data-accent="${name}"][data-theme="light"]`,
        { '--accent': channels(a[t][0]), '--accent-hover': channels(a[t][1]) },
      ]))),
    })),
  ],
} satisfies Config

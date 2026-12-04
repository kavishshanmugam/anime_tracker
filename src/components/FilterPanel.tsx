import { useState, type ReactNode } from 'react'

/**
 * One compact "Filters" button (with a count of what's on) + "Clear"; the filters themselves fold out below.
 * Meant to sit inside a `flex flex-wrap` controls row — the panel takes a full line of its own under the row.
 */
export default function FilterPanel({ count, onClear, clearable = count > 0, children }: {
  count: number
  onClear: () => void
  /** Offer "Clear" (defaults to: whenever a filter is on). */
  clearable?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open}
        className={`rounded-card border px-3 py-1.5 text-sm transition-colors ${count ? 'border-accent text-text-1' : 'border-border text-text-2 hover:bg-bg-1'}`}>
        Filters{count ? ` · ${count}` : ''} {open ? '▴' : '▾'}
      </button>
      {clearable && <button onClick={onClear} className="text-xs text-text-3 hover:text-text-1">Clear</button>}
      {/* Scrolls on its own: it can sit in a sticky header, where anything past the bottom of the window is unreachable. */}
      {open && <div className="order-last flex max-h-[50vh] basis-full flex-wrap items-center gap-2 overflow-y-auto rounded-card border border-border bg-bg-1 p-3">{children}</div>}
    </>
  )
}

/** Multi-pick as toggle chips (takes a full line inside the panel). Picks are matched without regard to case. */
export function FilterChips({ label, options, value, onChange }: { label: string; options: string[]; value: string[]; onChange: (v: string[]) => void }) {
  if (!options.length) return null
  return (
    <div className="flex basis-full flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs text-text-3">{label}</span>
      {options.map(o => {
        const same = (v: string) => v.toLowerCase() === o.toLowerCase()
        const on = value.some(same)
        return (
          <button key={o} aria-pressed={on} onClick={() => onChange(on ? value.filter(v => !same(v)) : [...value, o])}
            className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${on ? 'border-accent bg-accent/20 text-text-1' : 'border-border text-text-2 hover:bg-bg-2'}`}>
            {o}
          </button>
        )
      })}
    </div>
  )
}

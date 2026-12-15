import { NavLink } from 'react-router-dom'
import { ANIME_TABS } from '@/lib/nav'

/** The Anime section's own tabs: its home and the tracking pages (Tracking, Seasonal, Calendar, For You, Sequels, Browse). */
export default function AnimeTabs({ className = '' }: { className?: string }) {
  return (
    <nav aria-label="Anime" className={`flex flex-wrap gap-2 ${className}`}>
      {ANIME_TABS.map(t => (
        <NavLink key={t.to} to={t.to} end title={t.desc}
          className={({ isActive }) => `rounded-full border px-4 py-1.5 text-sm font-semibold transition-colors ${isActive ? 'border-accent bg-accent text-white' : 'border-border bg-bg-1 text-text-2 hover:text-text-1'}`}>
          {t.label}
        </NavLink>
      ))}
    </nav>
  )
}

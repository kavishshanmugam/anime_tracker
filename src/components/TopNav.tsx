import { useState, useEffect, useRef } from 'react'
import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import CommandPalette from './CommandPalette'
import { useNotifications } from '@/hooks/useNotifications'
import { syncAiringSchedules, syncTmdbTitles } from '@/lib/sync'
import { dubChanges } from '@/lib/dubs'
import { loadProfile, useProfile } from '@/hooks/useProfile'
import { Avatar } from './ProfileSettings'

import { NAV } from '@/lib/nav'
import { useUpdate } from '@/hooks/useUpdate'
import { useToast } from '@/hooks/useToast'
import { fmtBytes, serverConfig, serverConfigChanged } from '@/lib/server'
import { runPicks } from '@/lib/picks'

export { NAV }
// Airing sync runs once per app session (TopNav mounts on several pages).
let syncStarted = false

const Icon = {
  search: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.35-4.35" /></svg>,
  stats: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 20V10M12 20V4M19 20v-7" /></svg>,
  gear: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33h0a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51h0a1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82v0a1.65 1.65 0 001.51 1H21a2 2 0 110 4h-.09a1.65 1.65 0 00-1.51 1z" /></svg>,
  bell: <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 01-3.46 0" /></svg>,
}

/**
 * How many downloads Sonarr / Radarr have going (the Server tab's badge). Asked every 30 s while the window is visible,
 * and only when one of them is set up.
 */
function useDownloading(): number {
  const [n, setN] = useState(0)
  useEffect(() => {
    let alive = true
    const load = () => serverConfig().then(c => {
      if (!c?.sonarr && !c?.radarr) { setN(0); return }
      if (!document.hidden) return window.api.server.queue().then(q => { if (alive) setN(q.items.filter(i => i.status === 'downloading' || i.status === 'queued').length) })
    }).catch(() => {})
    load()
    const t = setInterval(load, 30_000)
    document.addEventListener('visibilitychange', load)
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', load) }
  }, [])
  return n
}

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close() }
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [open, close])
  return ref
}

/** Crunchyroll-style top navigation. `overlay` makes it transparent over a hero banner. */
export default function TopNav({ overlay = false }: { overlay?: boolean }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [menu, setMenu] = useState<'bell' | null>(null)
  const { notifications, unreadCount, addNotification, markAllRead, clearAll } = useNotifications()
  const close = () => setMenu(null)
  const profile = useProfile()
  const update = useUpdate()
  const { toast } = useToast()
  const bellRef = useOutside(menu === 'bell', close)
  const downloading = useDownloading()

  useEffect(close, [location.pathname])

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // No focus check on purpose: Ctrl+K also works while typing in an input. (Caps Lock gives 'K'.)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen(true) }
    }
    window.addEventListener('keydown', onKeyDown)
    // Keys pressed inside the player's webview never reach this window; main forwards Ctrl+K from there.
    const off = window.api?.app.onOpenPalette(() => setPaletteOpen(true))
    return () => { window.removeEventListener('keydown', onKeyDown); off?.() }
  }, [])

  // Sync airing schedules once per app start and feed notifications.
  useEffect(() => {
    if (syncStarted) return
    syncStarted = true
    const run = async () => {
      // Movies / TV (TMDB) alongside, not after, the anime sync.
      syncTmdbTitles().then(async notifs => { if (notifs.length && (await loadProfile()).notify.episodes) for (const n of notifs) addNotification(n) }).catch(() => {})
      try {
        const { notifications: notifs } = await syncAiringSchedules()
        const { notify } = await loadProfile() // Settings → Profile → Notifications
        for (const n of notifs) if (n.type === 'sequel' ? notify.sequels : notify.episodes) addNotification(n)
      } catch { /* offline */ }
      // English dub news for shows in your lists (new dubs, dubs that finished).
      try {
        const library = await window.api.db.getLibrary()
        if ((await loadProfile()).notify.dubs) for (const c of await dubChanges(library)) addNotification({ type: 'dub', ...c })
      } catch { /* offline */ }
      // Automatic picks (off unless switched on; at most once a day — runPicks keeps the date).
      try {
        const picked = await runPicks(await window.api.db.getLibrary())
        if (picked.length) { serverConfigChanged(); toast(`Picked for you and asked Radarr for: ${picked.join(', ')}`) }
      } catch { /* offline */ }
    }
    run()
    // Re-sync every 3 hours so newly announced / delayed episodes are picked up while the app stays open.
    setInterval(run, 3 * 3_600_000) // app-lifetime timer; started once
  }, [addNotification])

  // A "Ready to watch" notification was clicked: its title page.
  useEffect(() => window.api?.app.onOpen(p => { if (/^\/anime\/\d+$/.test(p)) navigate(p) }), [navigate])

  // The automatic clean-up of the home server removed something: said at once, and kept in the notifications.
  useEffect(() => window.api?.server.onCleaned(removed => {
    if (!Array.isArray(removed) || !removed.length) return
    const body = removed.map(r => `${r.title} — ${r.what}${r.size ? ` (${fmtBytes(r.size)})` : ''}`).join('; ')
    toast(`Removed from your home server: ${body}`)
    addNotification({ type: 'server', title: `Removed from your home server (${new Date().toLocaleString()})`, body })
  }), [addNotification, toast])

  const link = (active: boolean) =>
    `relative flex h-full shrink-0 items-center whitespace-nowrap px-3 xl:px-4 text-sm font-semibold transition-colors ${active ? 'text-text-1' : 'text-text-2 hover:text-text-1'}
     after:absolute after:bottom-0 after:left-3 after:right-3 after:h-[3px] after:rounded-full ${active ? 'after:bg-accent' : 'after:bg-transparent'}`
  const iconBtn = 'relative flex h-10 w-10 items-center justify-center rounded-full text-text-2 hover:text-text-1 hover:bg-text-1/5 transition-colors'

  return (
    <>
      <header
        data-theme={overlay ? 'dark' : undefined /* floating over the hero art */}
        className={`sticky top-0 z-40 flex h-[60px] shrink-0 items-stretch px-4 lg:px-8 transition-colors duration-300 ${
          // Over a hero: clear, with a soft shade for the links. Scrolled (or a page without a hero): frosted glass, nearly solid.
          overlay ? 'bg-gradient-to-b from-black/70 via-black/25 to-transparent' : 'bg-bg-1/85 backdrop-blur-xl backdrop-saturate-150 border-b border-border/60 shadow-[0_2px_18px_rgba(0,0,0,.3)]'
        }`}
      >
        {/* Logo */}
        <button onClick={() => navigate('/')} className="mr-4 flex items-center gap-2">
          {/* The app's mark (resources/logo.svg, also the app icon): a house with a play button, in the accent colour. */}
          <svg className="h-8 w-8 text-accent" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z" /><path d="M10 10.75v6.5l5.25-3.25z" fill="currentColor" />
          </svg>
          <span className="font-display text-lg font-bold tracking-wide text-text-1 hidden whitespace-nowrap sm:block [.tv_&]:hidden">HOME MEDIA</span>
        </button>

        <nav className="flex min-w-0 items-stretch overflow-x-auto [scrollbar-width:none]">
          {NAV.map(n => (
            <NavLink key={n.to} to={n.to} end title={n.desc} className={({ isActive }) => link(isActive || !!n.also?.includes(location.pathname))}>
              {n.label}
              {n.to === '/server' && downloading > 0 && (
                <span title={`${downloading} downloading`} className="ml-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-white">{downloading}</span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="min-w-2 flex-1" />

        <div className="flex shrink-0 items-center gap-1">
          {update.available && (
            <button onClick={() => navigate('/settings?tab=about')} title={`Home Media ${update.latest} is available — open Settings to get it`}
              className="mr-1 whitespace-nowrap rounded-full border border-accent/40 bg-accent/10 px-3 py-1 text-xs font-semibold text-accent transition-colors hover:bg-accent/20">
              Update available
            </button>
          )}
          {/* Search: a real box on wide windows, an icon on narrow ones */}
          <button onClick={() => setPaletteOpen(true)} title="Search or run a command (Ctrl+K)"
            className="mr-1 hidden h-9 w-56 items-center gap-2 rounded-full border border-border bg-bg-0/50 px-3 text-sm text-text-3 transition-colors hover:border-accent hover:text-text-1 xl:flex">
            {Icon.search}<span className="flex-1 text-left">Search…</span><kbd className="font-mono text-[10px] opacity-70">Ctrl K</kbd>
          </button>
          <button onClick={() => setPaletteOpen(true)} className={`${iconBtn} xl:hidden`} title="Search (Ctrl+K)">{Icon.search}</button>

          <div ref={bellRef} className="relative">
            <button
              onClick={() => { if (menu === 'bell' && unreadCount > 0) markAllRead(); setMenu(m => m === 'bell' ? null : 'bell') }}
              className={iconBtn} title="Notifications">
              {Icon.bell}
              {unreadCount > 0 && (
                <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-white">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>
            {menu === 'bell' && (
              <div className="absolute right-0 mt-2 w-80 overflow-hidden rounded-card border border-border bg-bg-1 shadow-2xl">
                <div className="flex items-center justify-between border-b border-border px-3 py-2">
                  <span className="text-sm font-semibold text-text-1">Notifications</span>
                  {notifications.length > 0 && <button onClick={clearAll} className="text-xs text-text-3 hover:text-text-1">Clear all</button>}
                </div>
                <div className="max-h-96 overflow-y-auto">
                  {notifications.length === 0 ? (
                    <p className="px-3 py-8 text-center text-sm text-text-3">You're all caught up</p>
                  ) : notifications.map(n => (
                    <button key={n.id}
                      onClick={() => { if (n.animeId) { navigate(`/anime/${n.animeId}`); close() } }}
                      className={`w-full border-b border-border px-3 py-2.5 text-left last:border-0 hover:bg-bg-2 ${!n.read ? 'bg-accent/5' : ''}`}>
                      <div className="flex items-start gap-2">
                        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.type === 'new_episode' ? 'bg-accent' : 'bg-status-completed'}`} />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-text-1">{n.title}</p>
                          <p className="line-clamp-2 text-xs text-text-2">{n.body}</p>
                          <p className="mt-0.5 text-[10px] text-text-3">{new Date(n.createdAt).toLocaleDateString()}</p>
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button onClick={() => navigate('/stats')} title="Stats"
            className={`${iconBtn} ${location.pathname.startsWith('/stats') ? '!text-accent' : ''}`}>{Icon.stats}</button>
          <button onClick={() => navigate('/settings')} title="Settings"
            className={`${iconBtn} ${location.pathname.startsWith('/settings') ? '!text-accent' : ''}`}>{Icon.gear}</button>
          <button onClick={() => navigate('/settings?tab=profile')} title={profile.name ? `${profile.name} — profile` : 'Set up your profile'}
            className="ml-1 flex items-center gap-2 rounded-full p-1 pr-1 text-sm font-semibold text-text-2 hover:bg-text-1/5 hover:text-text-1 2xl:pr-3">
            <Avatar profile={profile} />
            {profile.name && <span className="hidden max-w-[120px] truncate 2xl:block">{profile.name}</span>}
          </button>
        </div>
      </header>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  )
}

import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useSearch } from '@/hooks/useSearch'
import { displayTitle } from '@/lib/title'
import { anilistPath, tmdbPath } from '@/lib/watch'
import { MEDIA_LABEL, isAnime, mediaTypeOf, tmdbHasKey } from '@/lib/media'
import type { Anime } from '@/types'
import { useLibrary } from '@/hooks/useLibrary'
import { rowMatcher } from '@/lib/mylist'
import { isSeen } from '@/lib/seen'
import { useToast } from '@/hooks/useToast'
import type { ScheduleRow } from '@/lib/upnext'
import { serverConfig } from '@/lib/server'
import { ACTIONS, continueActions, filterActions, moveIndex, type PaletteAction } from '@/lib/palette'

interface CommandPaletteProps {
  open: boolean
  onClose: () => void
}

export default function CommandPalette({ open, onClose }: CommandPaletteProps) {
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const navigate = useNavigate()
  const { query, setQuery, results, loading, more } = useSearch()
  const [hasServer, setHasServer] = useState(false)
  const [hasKey, setHasKey] = useState(true)
  /** What had the focus before the palette opened: it gets it back on close (TV mode keeps its place). */
  const before = useRef<HTMLElement | null>(null)
  const { entries, refresh } = useLibrary()
  const { toast } = useToast()
  const [schedule, setSchedule] = useState<ScheduleRow[]>([])

  // Actions first (all of them until you type, then the ones matching), anime results under them.
  const actions = useMemo(
    // "Go to Server" only once Sonarr or Radarr is set up.
    () => open ? filterActions([...continueActions(entries, schedule), ...ACTIONS.filter(a => hasServer || a.id !== 'go:/server')], query) : [],
    [open, entries, schedule, query, hasServer],
  )
  const shown = loading ? [] : results
  const rowOf = useMemo(() => rowMatcher(entries), [entries])
  /** Search keeps seen titles, marked ✓ Seen. */
  const seenOf = (a: (typeof results)[number]) => isSeen(rowOf({ id: a.id || null, anilistId: a.anilist_id, malId: a.mal_id, type: a.media_type, tmdbId: a.tmdb_id })?.entry)
  const count = actions.length + shown.length

  useEffect(() => {
    if (open) {
      setQuery('')
      setSelectedIndex(0)
      serverConfig().then(c => setHasServer(!!(c?.sonarr || c?.radarr)))
      tmdbHasKey().then(setHasKey)
      before.current = document.activeElement as HTMLElement | null
    } else if (before.current) {
      const el = before.current
      before.current = null
      if (el.isConnected) requestAnimationFrame(() => el.focus({ preventScroll: true }))
    }
    if (open) {
      // ponytail: raf to wait for mount
      requestAnimationFrame(() => inputRef.current?.focus())
      // Which episodes have aired, for "Continue watching" (same window as Home's Up Next).
      const from = new Date(Date.now() - 400 * 86_400_000).toISOString()
      const to = new Date(Date.now() + 120 * 86_400_000).toISOString()
      window.api?.db.getAiringSchedule(from, to, true).then(rows => setSchedule(rows as ScheduleRow[])).catch(() => {})
      // The player writes progress straight to the database, so re-read the library: otherwise "Continue watching"
      // would offer the episode you just finished.
      refresh().catch(() => {})
    }
  }, [open])

  useEffect(() => {
    setSelectedIndex(0)
  }, [results, query])

  useEffect(() => {
    listRef.current?.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex])

  const runAction = (a: PaletteAction) => {
    onClose()
    Promise.resolve().then(() => a.run({ navigate, library: entries, toast })).catch(() => toast(`"${a.label}" failed`))
  }

  const go = useCallback(
    (a: Anime) => {
      onClose()
      // Search results from AniList / TMDB aren't saved yet (id 0) → open them by AniList / TMDB id.
      if (a.id) navigate(`/anime/${a.id}`)
      else if (a.anilist_id) navigate(anilistPath(a.anilist_id))
      else if (a.tmdb_id && !isAnime(a)) navigate(tmdbPath(a.media_type as 'movie' | 'tv', a.tmdb_id))
    },
    [navigate, onClose],
  )

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((i) => moveIndex(i, 1, count))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((i) => moveIndex(i, -1, count))
    } else if (e.key === 'Enter') {
      // Nothing listed (or still searching) → Enter does nothing.
      const action = actions[selectedIndex], anime = shown[selectedIndex - actions.length]
      if (action) runAction(action)
      else if (anime) go(anime)
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh]"
      onClick={onClose}
    >
      <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" />
      <div
        className="relative w-full max-w-lg rounded-card border border-border bg-bg-1 shadow-2xl"
        data-command-palette
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="flex items-center border-b border-border px-4">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="shrink-0 text-text-3">
            <circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" />
          </svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search or type a command..."
            className="flex-1 bg-transparent px-3 py-4 text-sm text-text-1 placeholder:text-text-3 focus:outline-none"
          />
          <kbd className="rounded bg-bg-2 px-1.5 py-0.5 font-mono text-xs text-text-3">Esc</kbd>
        </div>

        <ul ref={listRef} className="max-h-96 overflow-y-auto p-2">
          {actions.map((a, i) => (
            <li key={a.id}>
              <button
                onClick={() => runAction(a)}
                data-selected={i === selectedIndex || undefined}
                className={`flex w-full items-baseline gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                  i === selectedIndex ? 'bg-bg-2 text-text-1' : 'text-text-2 hover:bg-bg-2'
                }`}
              >
                <span className="shrink-0 font-medium text-text-1">{a.label}</span>
                {a.hint && <span className="truncate text-xs text-text-3">{a.hint}</span>}
              </button>
            </li>
          ))}
          {(loading || (more && count === 0)) && (
            <li className="px-3 py-6 text-center text-sm text-text-3">Searching...</li>
          )}
          {!loading && !more && query && count === 0 && (
            <li className="px-3 py-6 text-center text-sm text-text-3">No results found</li>
          )}
          {!loading &&
            results.map((anime, i) => (
              <li key={anime.id || `${mediaTypeOf(anime)}-${anime.anilist_id ?? anime.tmdb_id}`}>
                <button
                  onClick={() => go(anime)}
                  data-selected={i + actions.length === selectedIndex || undefined}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                    i + actions.length === selectedIndex ? 'bg-bg-2 text-text-1' : 'text-text-2 hover:bg-bg-2'
                  }`}
                >
                  {anime.cover_url ? (
                    <img
                      src={anime.cover_url}
                      alt=""
                      className="h-10 w-7 shrink-0 rounded object-cover"
                    />
                  ) : (
                    <div className="h-10 w-7 shrink-0 rounded bg-bg-2" />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-text-1">{displayTitle(anime)}{seenOf(anime) && <span title="You have seen this" className="ml-2 rounded bg-status-completed/15 px-1.5 py-0.5 text-[10px] font-bold uppercase text-status-completed">✓ Seen</span>}</p>
                    <p className="text-xs text-text-3">
                      {[isAnime(anime) ? anime.format : MEDIA_LABEL[mediaTypeOf(anime)], anime.season_year].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                </button>
              </li>
            ))}
        </ul>
        {!hasKey && (
          <button onClick={() => { onClose(); navigate('/settings?tab=accounts') }}
            className="block w-full border-t border-border px-4 py-2.5 text-left text-xs text-text-3 hover:bg-bg-2 hover:text-text-1">
            Movies and TV shows need a free TMDB API key — <span className="text-accent">Settings → Accounts</span>
          </button>
        )}
      </div>
    </div>
  )
}

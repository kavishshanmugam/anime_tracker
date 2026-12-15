import { useState, useMemo, useEffect } from 'react'
import { LISTED, inMyList, stopQuietly } from '@/lib/mylist'
import { dayKey } from '@/lib/stats'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { getAnimeByMalId, mapAniListToAnime } from '@/lib/anilist'
import AnimeGrid from '@/components/AnimeGrid'
import AnimeCard from '@/components/AnimeCard'
import StatusBadge from '@/components/StatusBadge'
import ProgressBar from '@/components/ProgressBar'
import { SkeletonGrid } from '@/components/Skeleton'
import EmptyState from '@/components/EmptyState'
import FilterSelects from '@/components/FilterSelects'
import { useDubs } from '@/hooks/useDubs'
import type { MyStatus, Anime } from '@/types'
import { displayTitle } from '@/lib/title'
import { announceCompleted } from '@/components/FinishedModal'
import { watchPath } from '@/lib/watch'
import { progressAfterWatching } from '@/lib/progress'
import { hasLocal, onServerChanged, serverLabel, serverScope, serverStatuses } from '@/lib/server'
import type { ServerStatus } from '@/types'
import { MEDIA_TABS, PLAYBACK_LATER, completionTotal, isAnime, mediaTypeOf, parseMediaFilter, type MediaFilter } from '@/lib/media'
import FilterPanel, { FilterChips } from '@/components/FilterPanel'
import TagEditor, { TagManager } from '@/components/TagEditor'
import { LIBRARY_SORTS, NO_FILTERS, activeFilterCount, matchesFilters, parseFilters, bulkPatch, canonicalTag, cleanTag, parseTags, pruneFilters, sortLibrary, tagCounts,
  type BulkAction, type LibraryFilters, type LibrarySort } from '@/lib/library'

type ViewMode = 'grid' | 'list'
const FORMAT_LABEL: Record<string, string> = { TV: 'TV Series', TV_SHORT: 'TV Short', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music' }
const stored = (key: string) => { try { return localStorage.getItem(key) } catch { return null } }
const store = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* private mode */ } }

const STATUS_TABS: { value: MyStatus | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'watching', label: 'Watching' },
  { value: 'completed', label: 'Completed' },
  { value: 'plan_to_watch', label: 'Plan to Watch' },
  { value: 'on_hold', label: 'On Hold' },
  { value: 'dropped', label: 'Dropped' },
]

export default function Library() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { entries: allEntries, loading, updateEntry, deleteEntry, refresh } = useLibrary()
  const { toast } = useToast()

  const urlStatus = (searchParams.get('status') as MyStatus | null) || 'all'
  const [statusFilter, setStatusFilter] = useState<MyStatus | 'all'>(urlStatus)

  // Re-sync filter when URL param changes (e.g. back/forward navigation)
  useEffect(() => { setStatusFilter(urlStatus) }, [urlStatus])
  // Sort and filters are remembered between visits.
  const [sortKey, setSortState] = useState<LibrarySort>(() => { const s = stored('library_sort'); return LIBRARY_SORTS.some(o => o.value === s) ? s as LibrarySort : 'last_updated' })
  const setSortKey = (s: LibrarySort) => { setSortState(s); store('library_sort', s) }
  const [filters, setFilters] = useState<LibraryFilters>(() => parseFilters(stored('library_filters')))
  const setFilter = (patch: Partial<LibraryFilters>) => setFilters(prev => { const next = { ...prev, ...patch }; store('library_filters', JSON.stringify(next)); return next })
  // MAL-style table by default; your choice is remembered.
  const [view, setViewState] = useState<ViewMode>(() => stored('library_view') === 'grid' ? 'grid' : 'list')
  const setView = (v: ViewMode) => { setViewState(v); store('library_view', v) }
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [bulkTag, setBulkTag] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [menuOpen, setMenuOpen] = useState<number | null>(null)
  const [tagEdit, setTagEdit] = useState<number | null>(null)
  const [manageTags, setManageTags] = useState(false)
  const dubOf = useDubs()
  // Home server badges: one request for the whole list, after it is shown; nothing is asked unless a server is set up.
  const [onServer, setOnServer] = useState<Record<number, ServerStatus>>({})
  const entryIds = allEntries.map(e => e.id).join()
  useEffect(() => {
    let live = true
    const load = () => { serverStatuses(allEntries).then(s => { if (live) setOnServer(s) }) }
    load()
    const off = onServerChanged(load) // titles matched in the background since the answer: ask again
    return () => { live = false; off() }
  }, [entryIds]) // eslint-disable-line react-hooks/exhaustive-deps
  const serverBadge = (id: number) => {
    const s = onServer[id], label = serverLabel(s)
    return label ? <span title={serverScope(s)} className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${s.downloading != null ? 'bg-accent/15 text-accent' : s.attention ? 'bg-status-onhold/15 text-status-onhold' : s.have ? 'bg-status-completed/15 text-status-completed' : 'bg-bg-2 text-text-2'}`}>{label}</span> : null
  }

  // All / Anime / Movies / TV (remembered). Everything below works on the chosen type's rows.
  // Tracking is under the Anime tab: Anime until another type is picked (then remembered, All included).
  const [media, setMediaState] = useState<MediaFilter>(() => parseMediaFilter(stored('library_type') ?? 'anime'))
  const setMedia = (m: MediaFilter) => { setMediaState(m); store('library_type', m) }
  const entries = useMemo(() => media ? allEntries.filter(e => mediaTypeOf(e) === media) : allEntries, [allEntries, media])

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = { all: entries.length }
    for (const e of entries) counts[e.entry.my_status] = (counts[e.entry.my_status] || 0) + 1
    return counts
  }, [entries])

  // ponytail: derive filter options from current entries
  const allGenres = useMemo(() => {
    const set = new Set<string>()
    for (const e of entries) {
      try { for (const g of JSON.parse(e.genres ?? '[]')) set.add(g) } catch {}
      // "Isekai" is a tag on AniList, not a genre — offer it as one.
      try { if (JSON.parse(e.tags ?? '[]').includes('Isekai')) set.add('Isekai') } catch {}
    }
    return [...set].sort()
  }, [entries])

  const allFormats = useMemo(() => {
    const set = new Set<string>()
    for (const e of entries) { if (e.format) set.add(e.format) }
    return [...set].sort()
  }, [entries])

  const allYears = useMemo(() => {
    const set = new Set<number>()
    for (const e of entries) { if (e.season_year) set.add(e.season_year) }
    return [...set].sort((a, b) => b - a)
  }, [entries])

  const tagNames = useMemo(() => tagCounts(entries).map(t => t.name), [entries])
  // Pick up changes made on other pages (tags, status) — the shared library only reloads when asked.
  useEffect(() => { refresh().catch(() => {}) }, [refresh])
  const allStudios = useMemo(() => [...new Set(entries.map(e => e.studio).filter((s): s is string => !!s))].sort(), [entries])

  // A saved filter whose value has left the list (last show from a studio removed, tag renamed or deleted) can't
  // stay on behind a control that reads "Any". Only judged once the list has really loaded.
  useEffect(() => {
    if (loading || !entries.length) return
    const next = pruneFilters(filters, { genres: allGenres, formats: allFormats, years: allYears.map(String), studios: allStudios, tags: tagNames })
    if (next !== filters) setFilter(next)
  }, [entries, loading]) // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    let items = entries
    if (statusFilter !== 'all') items = items.filter(e => e.entry.my_status === statusFilter)
    if (search.trim()) {
      const q = search.toLowerCase()
      items = items.filter(e =>
        e.title.toLowerCase().includes(q) || (e.title_en ?? '').toLowerCase().includes(q) ||
        e.title_en?.toLowerCase().includes(q) ||
        e.title_jp?.toLowerCase().includes(q)
      )
    }
    items = items.filter(e => matchesFilters(e, filters))
    const audioFilter = filters.audio
    if (audioFilter) items = items.filter(e => {
      const d = dubOf(e.mal_id, e.airing_status)
      return audioFilter === 'dub' ? d === 'complete' || d === 'ongoing' : audioFilter === 'dub_complete' ? d === 'complete' : d !== 'complete' && d !== 'ongoing'
    })
    return sortLibrary(items, sortKey)
  }, [entries, statusFilter, sortKey, search, filters, dubOf])

  const toggleSelect = (id: number) => {
    setSelected(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  // Ticks only ever apply to what's on screen: changing the tab, a filter or the search starts over.
  useEffect(() => { setSelected(new Set()); setConfirmRemove(false) }, [statusFilter, filters, search, media])
  const picked = filtered.filter(i => selected.has(i.id))
  const allPicked = filtered.length > 0 && picked.length === filtered.length

  /** Apply one edit to every ticked show (null = remove from the list): one batch write, one reload, one toast. */
  const runBulk = async (action: BulkAction | null) => {
    setBulkBusy(true)
    setConfirmRemove(false)
    const today = dayKey(new Date())
    const ops = picked.map(item => ({ anime_id: item.id, patch: action ? bulkPatch(item, action, today, tagNames) : null }))
      .filter(o => !action || o.patch)
    const skipped = picked.length - ops.length
    const { done, failed } = ops.length ? await window.api.db.bulkLibrary(ops).catch(() => ({ done: 0, failed: ops.length })) : { done: 0, failed: 0 }
    // Out of My List in bulk (removed, or set to Completed / On hold / Dropped): downloads My List started stop. Files
    // are never deleted in bulk.
    const out = !action || ('status' in action && !LISTED.includes(action.status))
      ? picked.filter(i => inMyList(i.entry) && ops.some(o => o.anime_id === i.id)).map(i => i.id) : []
    const stopped = done ? await stopQuietly(out) : 0
    await refresh()
    setBulkBusy(false)
    setSelected(new Set())
    setBulkTag('')
    const what = !action ? 'removed from your list' : 'status' in action ? `set to ${STATUS_TABS.find(t => t.value === action.status)?.label}`
      : 'score' in action ? (action.score ? `scored ${action.score}` : 'score cleared') : `tagged "${canonicalTag(action.tag, tagNames)}"`
    // ponytail: a bulk change never asks the home server (it could request dozens of titles); each title's "+ My List" / Get it does.
    const listedNow = !!action && 'status' in action && (action.status === 'watching' || action.status === 'plan_to_watch')
    toast(`${done} ${done === 1 ? 'show' : 'shows'} ${what}${skipped ? ` · ${skipped} skipped` : ''}${failed ? ` · ${failed} failed` : ''}${listedNow && done ? ' — not sent to your home server (use Get it on My List for the ones to download)' : ''}${stopped ? ` · Stopped downloads for ${stopped} ${stopped === 1 ? 'title' : 'titles'} (files kept)` : ''}`)
  }

  const handleMarkCompleted = async (anime: Anime & { entry: any }) => {
    const now = dayKey(new Date())
    await updateEntry(anime.id, {
      my_status: 'completed' as MyStatus,
      progress: anime.episodes_total ?? anime.entry.progress,
      finished_at: now,
    })
    toast(`${displayTitle(anime)} marked completed`)
    setMenuOpen(null)
    announceCompleted(anime.id)
  }

  /** +1 episode straight from the list (finishing the last one completes the show). */
  const handlePlusOne = async (anime: Anime & { entry: any }) => {
    const patch = progressAfterWatching({ entry: anime.entry, episode: (anime.entry.progress ?? 0) + 1, episodesTotal: completionTotal(anime) })
    if (!patch) return
    await updateEntry(anime.id, patch)
    if (patch.my_status === 'completed') announceCompleted(anime.id)
  }

  const handleRemove = async (anime: Anime) => {
    await deleteEntry(anime.id)
    toast(`${displayTitle(anime)} removed`)
    setMenuOpen(null)
  }

  const handleEnrich = async (anime: Anime) => {
    if (!window.api || !anime.mal_id) return
    try {
      const media = await getAnimeByMalId(anime.mal_id)
      const mapped = mapAniListToAnime(media)
      await window.api.db.upsertAnime({ ...mapped, mal_id: anime.mal_id })
      toast(`Enriched "${displayTitle(anime)}"`)
      refresh()
    } catch {
      toast('Could not find on AniList')
    }
    setMenuOpen(null)
  }

  const handleAnimeClick = (anime: Anime) => navigate(`/anime/${anime.id}`)

  const tagPopover = (animeId: number) => (
    <div onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}
      className="absolute right-0 z-20 mt-1 w-64 cursor-default rounded-card border border-border bg-bg-1 p-3 text-left shadow-lg">
      <TagEditor animeId={animeId} autoFocus />
      <button onClick={() => setTagEdit(null)} className="mt-2 text-xs text-text-3 hover:text-text-1">Done</button>
    </div>
  )

  if (loading) return <div><SkeletonGrid /></div>
  const sel = 'rounded-card border border-border bg-bg-1 px-2 py-1.5 text-sm text-text-1'

  return (
    <div className="flex flex-col h-full">
      {/* Header + tabs */}
      <div className="sticky top-[60px] z-20 -mx-4 space-y-4 bg-bg-0/95 px-4 pt-2 pb-3 backdrop-blur lg:-mx-10 lg:px-10">
        <h1 className="font-display text-3xl font-black text-text-1">Tracking</h1>
        <div className="flex items-center gap-6 overflow-x-auto border-b border-border">
          {STATUS_TABS.map(tab => (
            <button
              key={tab.value}
              onClick={() => { setStatusFilter(tab.value); navigate(tab.value === 'all' ? '/library' : `/library?status=${tab.value}`, { replace: true }) }}
              className={`relative whitespace-nowrap pb-3 text-sm font-bold transition-colors
                after:absolute after:inset-x-0 after:bottom-0 after:h-[3px] after:rounded-full ${
                statusFilter === tab.value ? 'text-text-1 after:bg-accent' : 'text-text-3 hover:text-text-1 after:bg-transparent'
              }`}
            >
              {tab.value === 'plan_to_watch' ? 'Watchlist' : tab.label}
              <span className="ml-1.5 font-mono text-xs font-normal opacity-60">{statusCounts[tab.value] || 0}</span>
            </button>
          ))}
        </div>

        {/* Controls row */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex overflow-hidden rounded-card border border-border" role="group" aria-label="Type">
            {MEDIA_TABS.map(([value, label]) => (
              <button key={value} onClick={() => setMedia(value)} aria-pressed={media === value}
                className={`px-3 py-1.5 text-sm font-semibold ${media === value ? 'bg-accent text-white' : 'bg-bg-1 text-text-2 hover:text-text-1'}`}>{label}</button>
            ))}
          </div>
          <input
            type="text"
            placeholder="Search library..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1 placeholder:text-text-3 focus:outline-none focus:border-accent w-56"
          />
          <select
            value={sortKey}
            onChange={e => setSortKey(e.target.value as LibrarySort)}
            className="rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1 focus:outline-none"
          >
            {LIBRARY_SORTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <FilterPanel count={activeFilterCount(filters)} onClear={() => setFilter(NO_FILTERS)}>
            <FilterChips label="Genre" options={allGenres} value={filters.genres} onChange={genres => setFilter({ genres })} />
            <select value={filters.format} onChange={e => setFilter({ format: e.target.value })} className={sel}>
              <option value="">Any format</option>
              {allFormats.map(f => <option key={f} value={f}>{FORMAT_LABEL[f] ?? f}</option>)}
            </select>
            <select value={filters.yearFrom} onChange={e => setFilter({ yearFrom: e.target.value })} className={sel} title="Year (or the first year of a range)">
              <option value="">Any year</option>
              {allYears.map(y => <option key={y} value={String(y)}>{y}</option>)}
            </select>
            <select value={filters.yearTo} onChange={e => setFilter({ yearTo: e.target.value })} className={sel} title="Last year of a range (leave empty for a single year)">
              <option value="">to…</option>
              {allYears.map(y => <option key={y} value={String(y)}>to {y}</option>)}
            </select>
            <select value={filters.scoreMin} onChange={e => setFilter({ scoreMin: e.target.value })} className={sel} title="Your score, at least">
              <option value="">Min score</option>
              {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n => <option key={n} value={String(n)}>{n}+</option>)}
            </select>
            <select value={filters.scoreMax} onChange={e => setFilter({ scoreMax: e.target.value })} className={sel} title="Your score, at most">
              <option value="">Max score</option>
              {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n => <option key={n} value={String(n)}>up to {n}</option>)}
            </select>
            <select value={filters.studio} onChange={e => setFilter({ studio: e.target.value })} className={sel}>
              <option value="">Any studio</option>
              {allStudios.map(s => <option key={s} value={s}>{s}</option>)}
            </select>
            <FilterChips label="Tags" options={tagNames} value={filters.tags} onChange={tags => setFilter({ tags })} />
            <FilterSelects audio={filters.audio} setAudio={audio => setFilter({ audio })} status={filters.airing} setStatus={airing => setFilter({ airing })} />
            <button onClick={() => setManageTags(m => !m)} className="text-xs text-text-3 hover:text-text-1">{manageTags ? 'Hide tag manager' : 'Manage tags…'}</button>
            {manageTags && <TagManager />}
          </FilterPanel>
          <div className="flex rounded-card border border-border overflow-hidden">
            <button
              onClick={() => setView('grid')}
              className={`px-2.5 py-1.5 text-sm ${view === 'grid' ? 'bg-accent text-text-1' : 'bg-bg-1 text-text-2'}`}
              aria-label="Grid view"
            >
              {/* grid icon */}
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="1" width="6" height="6" rx="1"/><rect x="9" y="1" width="6" height="6" rx="1"/><rect x="1" y="9" width="6" height="6" rx="1"/><rect x="9" y="9" width="6" height="6" rx="1"/></svg>
            </button>
            <button
              onClick={() => setView('list')}
              className={`px-2.5 py-1.5 text-sm ${view === 'list' ? 'bg-accent text-text-1' : 'bg-bg-1 text-text-2'}`}
              aria-label="List view"
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><rect x="1" y="2" width="14" height="2.5" rx="1"/><rect x="1" y="6.75" width="14" height="2.5" rx="1"/><rect x="1" y="11.5" width="14" height="2.5" rx="1"/></svg>
            </button>
          </div>
          <label className="ml-auto flex cursor-pointer items-center gap-2 text-sm text-text-2">
            <input type="checkbox" className="accent-accent" checked={allPicked} disabled={!filtered.length}
              onChange={() => setSelected(allPicked ? new Set() : new Set(filtered.map(i => i.id)))} />
            Select all
          </label>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 pt-6">
        {filtered.length === 0 ? (
          activeFilterCount(filters) > 0
            ? <EmptyState title="No shows match your filters" description={search ? 'Try a different search, or clear the filters.' : undefined}
                action={{ label: 'Clear filters', onClick: () => setFilter(NO_FILTERS) }} />
            : <EmptyState title="Nothing here yet" description={search ? 'Try a different search.' : media ? `No ${MEDIA_TABS.find(t => t[0] === media)![1].toLowerCase()} in this list. Find some in Browse.` : 'Your library is empty.'} />
        ) : view === 'grid' ? (
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {filtered.map(item => (
              <div key={item.id} className="group relative">
                <input type="checkbox" aria-label={`Select ${displayTitle(item)}`} checked={selected.has(item.id)} onChange={() => toggleSelect(item.id)}
                  className={`absolute left-2 top-2 z-10 h-4 w-4 cursor-pointer accent-accent transition-opacity focus:opacity-100 group-hover:opacity-100 ${selected.size ? '' : 'opacity-0'}`} />
                <AnimeCard anime={item} entry={item.entry} onClick={() => handleAnimeClick(item)} />
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  <StatusBadge status={item.entry.my_status} />
                  {serverBadge(item.id)}
                  {parseTags(item.entry.custom_tags).map(t => <span key={t} className="rounded-full bg-bg-2 px-2 py-0.5 text-[11px] text-text-2">{t}</span>)}
                </div>
                {/* Quick complete (watched it elsewhere) */}
                {item.entry.my_status !== 'completed' && item.airing_status !== 'RELEASING' && item.airing_status !== 'NOT_YET_RELEASED' && (
                  <button
                    onClick={e => { e.stopPropagation(); handleMarkCompleted(item) }}
                    title="Mark completed"
                    data-theme="dark"
                    className="absolute left-8 top-2 z-10 rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-status-completed opacity-0 transition-opacity hover:bg-status-completed hover:text-black group-hover:opacity-100"
                  >✓ Completed</button>
                )}
                {/* Quick menu */}
                <div className="absolute top-2 right-2 z-10">
                  <button
                    onClick={e => { e.stopPropagation(); setTagEdit(null); setMenuOpen(menuOpen === item.id ? null : item.id) }}
                    className="rounded bg-black/50 px-1.5 py-0.5 text-white text-xs opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/70"
                  >...</button>
                  {menuOpen === item.id && (
                    <div className="absolute right-0 mt-1 rounded-card border border-border bg-bg-1 py-1 shadow-lg z-20 w-40">
                      {item.airing_status !== 'RELEASING' && (
                        <button
                          onClick={e => { e.stopPropagation(); handleMarkCompleted(item) }}
                          className="block w-full px-3 py-1.5 text-left text-sm text-text-1 hover:bg-bg-2"
                        >Mark completed</button>
                      )}
                      <button
                        onClick={e => { e.stopPropagation(); setMenuOpen(null); setTagEdit(item.id) }}
                        className="block w-full px-3 py-1.5 text-left text-sm text-text-1 hover:bg-bg-2"
                      >Tags…</button>
                      {!item.cover_url && item.mal_id && (
                        <button
                          onClick={e => { e.stopPropagation(); handleEnrich(item) }}
                          className="block w-full px-3 py-1.5 text-left text-sm text-accent hover:bg-bg-2"
                        >Enrich from AniList</button>
                      )}
                      <button
                        onClick={e => { e.stopPropagation(); handleRemove(item) }}
                        className="block w-full px-3 py-1.5 text-left text-sm text-status-dropped hover:bg-bg-2"
                      >Remove</button>
                    </div>
                  )}
                  {tagEdit === item.id && tagPopover(item.id)}
                </div>
              </div>
            ))}
          </div>
        ) : (
          /* List view */
          <div className="space-y-1">
            <div className="flex items-center gap-4 border-b border-border px-3 pb-2 text-[11px] font-bold uppercase tracking-wide text-text-3">
              <span className="w-4" /><span className="w-7 text-right">#</span><span className="w-10" /><span className="flex-1">Title</span>
              <span className="w-16 text-center">Score</span><span className="w-16 text-center">Type</span>
              <span className="w-40">Progress</span><span className="w-24" /><span className="w-5" />
            </div>
            {filtered.map((item, i) => (
              <div
                key={item.id}
                role="button"
                tabIndex={0}
                onClick={() => handleAnimeClick(item)}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleAnimeClick(item) } }}
                className="flex items-center gap-4 rounded-card px-3 py-2 hover:bg-bg-1 cursor-pointer transition-colors group relative"
              >
                <input type="checkbox" aria-label={`Select ${displayTitle(item)}`} checked={selected.has(item.id)}
                  onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()} onChange={() => toggleSelect(item.id)}
                  className="h-4 w-4 shrink-0 cursor-pointer accent-accent" />
                <span className="w-7 shrink-0 text-right font-mono text-xs text-text-3">{i + 1}</span>
                <div className="h-14 w-10 shrink-0 overflow-hidden rounded bg-bg-2">
                  {item.cover_url && <img src={item.cover_url} alt="" loading="lazy" className="h-full w-full object-cover" />}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-1 text-sm font-semibold text-text-1">{displayTitle(item)}</p>
                  <div className="mt-0.5 flex items-center gap-2 text-xs text-text-3">
                    {statusFilter === 'all' && <StatusBadge status={item.entry.my_status} />}
                    <span>{[item.season_year, item.airing_status === 'RELEASING' ? 'Airing' : ''].filter(Boolean).join(' · ')}</span>
                    {serverBadge(item.id)}
                    {parseTags(item.entry.custom_tags).map(t => <span key={t} className="rounded-full bg-bg-2 px-2 py-0.5 text-[11px] text-text-2">{t}</span>)}
                  </div>
                </div>
                <select
                  value={item.entry.my_score || ''} title="Your score"
                  onClick={e => e.stopPropagation()}
                  onChange={e => updateEntry(item.id, { my_score: e.target.value ? Number(e.target.value) : null })}
                  className="w-16 shrink-0 rounded border border-transparent bg-transparent px-1 py-1 text-center font-mono text-sm text-text-1 hover:border-border focus:border-accent focus:outline-none"
                >
                  <option value="">-</option>
                  {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n}</option>)}
                </select>
                <span className="w-16 shrink-0 text-center text-xs text-text-2">{({ TV: 'TV', TV_SHORT: 'Short', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music' } as Record<string, string>)[item.format ?? ''] ?? '-'}</span>
                <div className="w-40 shrink-0" onClick={e => e.stopPropagation()}>
                  {mediaTypeOf(item) === 'movie' ? null /* a movie has no episodes to count ("0 / 1") */ : (
                  <ProgressBar current={item.entry.progress} total={item.episodes_total}
                    onIncrement={item.entry.my_status !== 'completed' && (!item.episodes_total || item.entry.progress < item.episodes_total) ? () => handlePlusOne(item) : undefined} />
                  )}
                </div>
                {isAnime(item) || hasLocal(item.id) /* a movie / TV show whose file is on the home server */ ? (
                <button
                  onClick={e => { e.stopPropagation(); const done = item.entry.my_status === 'completed' || (!!item.episodes_total && item.entry.progress >= item.episodes_total); navigate(watchPath(item, done ? 1 : item.entry.progress + 1)) }}
                  className="w-24 shrink-0 rounded-card border border-border px-2 py-1.5 text-xs font-semibold text-text-1 transition-colors hover:border-accent hover:bg-accent"
                >▶ {item.entry.my_status === 'completed' ? 'Rewatch' : item.entry.progress > 0 ? `Ep ${item.entry.progress + 1}` : 'Watch'}</button>
                ) : (
                  // Movies and TV shows without a file on the home server are tracked, not played: no Watch button.
                  // (the Type column already says Movie / TV: the cell stays empty)
                  <span className="w-24 shrink-0" title={PLAYBACK_LATER} />
                )}
                {/* list row menu */}
                <div className="relative">
                  <button
                    onClick={e => { e.stopPropagation(); setTagEdit(null); setMenuOpen(menuOpen === item.id ? null : item.id) }}
                    className="text-text-3 hover:text-text-1 text-sm px-1"
                  >...</button>
                  {menuOpen === item.id && (
                    <div className="absolute right-0 mt-1 rounded-card border border-border bg-bg-1 py-1 shadow-lg z-20 w-40">
                      {item.airing_status !== 'RELEASING' && (
                        <button
                          onClick={e => { e.stopPropagation(); handleMarkCompleted(item) }}
                          className="block w-full px-3 py-1.5 text-left text-sm text-text-1 hover:bg-bg-2"
                        >Mark completed</button>
                      )}
                      <button
                        onClick={e => { e.stopPropagation(); setMenuOpen(null); setTagEdit(item.id) }}
                        className="block w-full px-3 py-1.5 text-left text-sm text-text-1 hover:bg-bg-2"
                      >Tags…</button>
                      {!item.cover_url && item.mal_id && (
                        <button
                          onClick={e => { e.stopPropagation(); handleEnrich(item) }}
                          className="block w-full px-3 py-1.5 text-left text-sm text-accent hover:bg-bg-2"
                        >Enrich from AniList</button>
                      )}
                      <button
                        onClick={e => { e.stopPropagation(); handleRemove(item) }}
                        className="block w-full px-3 py-1.5 text-left text-sm text-status-dropped hover:bg-bg-2"
                      >Remove</button>
                    </div>
                  )}
                  {tagEdit === item.id && tagPopover(item.id)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Bulk action bar */}
      {picked.length > 0 && (
        <div className="sticky bottom-0 z-10 flex flex-wrap items-center gap-3 border-t border-border bg-bg-1 px-6 py-3">
          <span className="text-sm font-medium text-text-1">{picked.length} selected</span>
          {confirmRemove ? (
            <>
              <span className="text-sm text-text-2">Remove {picked.length} {picked.length === 1 ? 'show' : 'shows'} from your list? Progress and scores go with them.</span>
              <button onClick={() => runBulk(null)} className="rounded-card border border-status-dropped/60 px-3 py-1 text-sm font-medium text-status-dropped hover:bg-status-dropped/10">Yes, remove</button>
              <button onClick={() => setConfirmRemove(false)} className="text-sm text-text-2 hover:text-text-1">Cancel</button>
            </>
          ) : (
            <>
              <select value="" disabled={bulkBusy} onChange={e => e.target.value && runBulk({ status: e.target.value as MyStatus })} className={sel}>
                <option value="">Set status…</option>
                {STATUS_TABS.filter(t => t.value !== 'all').map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <select value="" disabled={bulkBusy} onChange={e => e.target.value && runBulk({ score: Number(e.target.value) || null })} className={sel}>
                <option value="">Set score…</option>
                {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n}</option>)}
                <option value="none">No score</option>
              </select>
              <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); if (cleanTag(bulkTag)) runBulk({ tag: bulkTag }) }}>
                <input value={bulkTag} onChange={e => setBulkTag(e.target.value)} list="bulk-tags" maxLength={40} placeholder="Add tag…" disabled={bulkBusy}
                  className="w-36 rounded-card border border-border bg-bg-0 px-2 py-1.5 text-sm text-text-1 placeholder:text-text-3 focus:border-accent focus:outline-none" />
                <datalist id="bulk-tags">{tagNames.map(t => <option key={t} value={t} />)}</datalist>
                <button type="submit" disabled={bulkBusy || !cleanTag(bulkTag)} className="rounded-card border border-border px-3 py-1.5 text-sm text-text-1 hover:bg-bg-2 disabled:opacity-40">Add</button>
              </form>
              <button disabled={bulkBusy} onClick={() => setConfirmRemove(true)} className="text-sm text-status-dropped hover:underline disabled:opacity-40">Remove from list</button>
              <button onClick={() => setSelected(new Set())} className="ml-auto text-sm text-text-2 hover:text-text-1">{bulkBusy ? 'Working…' : 'Clear selection'}</button>
            </>
          )}
        </div>
      )}
    </div>
  )
}

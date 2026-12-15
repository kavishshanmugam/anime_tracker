import { useEffect, useState } from 'react'

import { useNavigate } from 'react-router-dom'
import Shelf from './Shelf'
import PosterCard from './PosterCard'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { useMyList } from '@/hooks/useMyList'
import { serverConfig } from '@/lib/server'
import type { AnimeWithEntry, ServerRecent } from '@/types'

let remembered: { at: number; items: ServerRecent[] } | null = null
/** What the server imported in the last two weeks (asked at most once a minute; [] without Sonarr / Radarr). */
export function useRecent(): ServerRecent[] | null {
  const [items, setItems] = useState<ServerRecent[] | null>(remembered?.items ?? null)
  useEffect(() => {
    if (remembered && Date.now() - remembered.at < 60_000) return
    let alive = true
    serverConfig().then(async c => {
      if (!c?.sonarr && !c?.radarr) { if (alive) setItems([]); return }
      const r = await window.api.server.recent()
      const list = r.ok ? r.items : []
      remembered = { at: Date.now(), items: list }
      if (alive) setItems(list)
    }).catch(() => { if (alive) setItems([]) })
    return () => { alive = false }
  }, [])
  return items
}

/** The library row of an import, saved from TMDB first when it is not saved yet (0 = cannot be had). */
async function rowOf(r: ServerRecent): Promise<number> {
  if (r.animeId) return r.animeId
  if (!r.tmdbId) return 0
  const saved = await window.api.tmdb.ensure(r.service === 'radarr' ? 'movie' : 'tv', r.tmdbId).catch(() => null)
  return saved?.ok ? saved.id : 0
}

/** Open / play an imported title: Play starts the home-server player (a series at the next episode of your list). */
export function useReadyActions() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const { entries } = useLibrary()
  const open = async (r: ServerRecent) => {
    const id = await rowOf(r)
    if (id) navigate(`/anime/${id}`); else toast(`${r.title} is not in Home Media yet — search for it to open it`)
  }
  const play = async (r: ServerRecent) => {
    const id = await rowOf(r)
    if (!id) { toast(`${r.title} is not in Home Media yet — search for it to play it`); return }
    const entry = entries.find((e: AnimeWithEntry) => e.id === id)?.entry
    navigate(`/play/${id}/${r.service === 'radarr' ? 1 : (entry?.progress ?? 0) + 1}`)
  }
  return { open, play }
}

export const readyText = (r: ServerRecent) =>
  r.service === 'radarr' ? 'Movie' : r.episodes > 1 ? `${r.episodes} new episodes` : r.detail ?? 'New episode'

/** "Ready on your server": imports of the last two weeks, as posters with Play. `only`: one kind. */
export default function ReadyShelf({ title = 'Ready on your server', only }: { title?: string; only?: 'movie' | 'series' }) {
  const items = useRecent()
  const { open, play } = useReadyActions()
  const myList = useMyList()
  const save = (r: ServerRecent) => async () => { const id = await rowOf(r); if (!id) throw new Error('not saved'); return id }
  const shown = (items ?? []).filter(r => !only || (only === 'movie') === (r.service === 'radarr'))
  if (!shown.length) return null
  return (
    <Shelf title={title} subtitle="Downloaded in the last two weeks" viewAll="/server">
      {shown.map(r => (
        <PosterCard key={`${r.service}-${r.ref}`} width="w-[170px] lg:w-[190px]"
          title={r.title} cover={r.cover} preview={r.tmdbId ? { type: r.service === 'radarr' ? 'movie' : 'tv', tmdbId: r.tmdbId } : undefined}
          meta={[readyText(r), new Date(r.at).toLocaleDateString()]}
          subtitle={<span className="text-status-completed">{readyText(r)}</span>}
          onClick={() => open(r)} onPlay={() => play(r)}
          {...myList.cardProps({ id: r.animeId || null, type: r.service === 'radarr' ? 'movie' : 'tv', tmdbId: r.tmdbId }, save(r))} />
      ))}
    </Shelf>
  )
}

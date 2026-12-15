import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { serverChanged } from '@/lib/mylist'
import { mediaTypeOf } from '@/lib/media'
import { displayTitle } from '@/lib/title'
import RemovePanel, { btn, quiet } from './RemovePanel'
import type { Anime } from '@/types'

/**
 * "Removed from My List" (opened by askRemove in src/lib/mylist.ts; mounted once in Layout). Takes the title out of the
 * list when asked to (an entry only planned is removed; one with progress goes On hold, so the tracking keeps it),
 * tells the server to stop downloading it, and — when the server has it — asks: keep what is downloaded, or delete it
 * (RemovePanel, with its own confirmations).
 */
export default function MyListRemove() {
  const { refresh } = useLibrary()
  const { toast } = useToast()
  const [open, setOpen] = useState<{ anime: Anime; service: 'sonarr' | 'radarr'; message: string } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const on = async (e: Event) => {
      const { animeId, library, done } = (e as CustomEvent<{ animeId: number; library: boolean; done?: () => void }>).detail
      try {
        if (library) {
          const entry = await window.api.db.getLibraryEntry(animeId)
          if (entry && entry.my_status === 'plan_to_watch' && !entry.progress) await window.api.db.deleteLibraryEntry(animeId)
          else if (entry) await window.api.db.upsertLibraryEntry({ anime_id: animeId, my_status: 'on_hold' })
          await refresh()
        }
        const [r, anime] = await Promise.all([window.api.server.listRemove(animeId), window.api.db.getAnime(animeId)])
        serverChanged() // badges, the title page's box and the Server page are out of date now
        if (!r.onServer || !anime) { toast(r.message); return }
        setDeleting(false)
        setOpen({ anime, service: r.service ?? (mediaTypeOf(anime) === 'movie' ? 'radarr' : 'sonarr'), message: r.message })
      } catch { toast('Could not remove it from My List') } finally { done?.() }
    }
    window.addEventListener('mylist:remove', on)
    return () => window.removeEventListener('mylist:remove', on)
  }, [refresh, toast])
  useEffect(() => { if (open) keep.current?.focus() }, [open])
  const { pathname } = useLocation()
  useEffect(() => { setOpen(null) }, [pathname]) // another page: the question is gone (nothing deleted)

  if (!open) return null
  const name = open.service === 'radarr' ? 'Radarr' : 'Sonarr'
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={() => setOpen(null)}>
      <div role="dialog" aria-modal="true" aria-label="Removed from My List" onClick={e => e.stopPropagation()}
        className="w-full max-w-lg space-y-3 rounded-card border border-border bg-bg-1 p-5 text-sm shadow-2xl">
        <h2 className="font-display text-lg font-bold text-text-1">{displayTitle(open.anime)} — removed from My List</h2>
        <p className="text-text-2">{open.message}.</p>
        {!deleting ? (<>
          <p className="text-text-1">What is already on your home server: keep it, or delete it?</p>
          <div className="flex flex-wrap gap-2">
            <button ref={keep} onClick={() => { toast('Kept on your server'); setOpen(null) }} className={`${btn} bg-accent text-white hover:bg-accent-hover`}>Keep what's downloaded</button>
            <button onClick={() => setDeleting(true)} className={`${btn} border border-status-dropped text-status-dropped hover:bg-status-dropped hover:text-white`}>Delete from server…</button>
          </div>
        </>) : (
          <RemovePanel animeId={open.anime.id} anime={mediaTypeOf(open.anime) === 'anime' && open.service === 'sonarr'} name={name}
            onClose={() => setOpen(null)} onRemoved={() => { serverChanged(); setOpen(null) }} />
        )}
        {!deleting && <button onClick={() => setOpen(null)} className={quiet}>Close</button>}
      </div>
    </div>
  )
}

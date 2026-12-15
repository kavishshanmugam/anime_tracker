import { useState, useEffect } from 'react'
import { displayTitle } from '@/lib/title'
import { useNavigate } from 'react-router-dom'
import { useToast } from '@/hooks/useToast'
import { addToMyList } from '@/lib/mylist'
import EmptyState from '@/components/EmptyState'
import { SkeletonGrid } from '@/components/Skeleton'
import type { Anime, FranchiseWatch } from '@/types'

type FranchiseEntry = FranchiseWatch & { root: Anime; related: Anime }

export default function ComingForYou() {
  const navigate = useNavigate()
  const { toast } = useToast()
  const [items, setItems] = useState<FranchiseEntry[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!window.api) { setLoading(false); return }
    window.api.db.getFranchiseWatches()
      .then(data => setItems(data.filter(fw => fw.state === 'watching')))
      .catch(() => setItems([]))
      .finally(() => setLoading(false))
  }, [])

  const handleMute = async (fw: FranchiseEntry) => {
    if (!window.api) return
    await window.api.db.updateFranchiseWatchState(fw.id, 'muted')
    setItems(prev => prev.filter(i => i.id !== fw.id))
    toast('Muted - you won\'t see this again')
  }

  const handleDismiss = async (fw: FranchiseEntry) => {
    if (!window.api) return
    await window.api.db.updateFranchiseWatchState(fw.id, 'dismissed')
    setItems(prev => prev.filter(i => i.id !== fw.id))
    toast('Dismissed')
  }

  const handleAddToPlan = async (fw: FranchiseEntry) => {
    if (!window.api) return
    try { toast(await addToMyList(fw.related.id, await window.api.db.getLibraryEntry(fw.related.id))) } catch { toast('Failed to add') }
  }

  if (loading) return <div><SkeletonGrid count={4} /></div>

  if (items.length === 0) {
    return (
      <div>
        <h1 className="font-display text-3xl font-black text-text-1">Sequels &amp; Spin-offs</h1>
        <EmptyState
          title="No sequels or spin-offs announced for your shows yet."
          description="Home Media watches the anime you track and lists new seasons here when they are announced."
        />
      </div>
    )
  }

  return (
    <div>
      <h1 className="font-display text-3xl font-black text-text-1">Sequels &amp; Spin-offs</h1>
      <p className="mb-6 mt-1 text-sm text-text-3">Follow-ups to shows you've watched that aren't in your list yet.</p>
      <div className="grid gap-4 md:grid-cols-2">
        {items.map(fw => (
          <div key={fw.id} className="rounded-card border border-border bg-bg-1 p-4">
            <div className="flex gap-4">
              {/* Root anime */}
              <button onClick={() => navigate(`/anime/${fw.root.id}`)} className="shrink-0 w-20">
                <div className="aspect-[2/3] overflow-hidden rounded bg-bg-2">
                  {fw.root.cover_url ? (
                    <img src={fw.root.cover_url} alt={displayTitle(fw.root)} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-text-3 p-1">{displayTitle(fw.root)}</div>
                  )}
                </div>
              </button>

              {/* Arrow */}
              <div className="flex flex-col items-center justify-center shrink-0 text-text-3">
                <span className="text-lg">&rarr;</span>
              </div>

              {/* Related anime */}
              <button onClick={() => navigate(`/anime/${fw.related.id}`)} className="shrink-0 w-20">
                <div className="aspect-[2/3] overflow-hidden rounded bg-bg-2">
                  {fw.related.cover_url ? (
                    <img src={fw.related.cover_url} alt={displayTitle(fw.related)} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-text-3 p-1">{displayTitle(fw.related)}</div>
                  )}
                </div>
              </button>

              {/* Info */}
              <div className="flex-1 min-w-0 space-y-1.5">
                <p className="text-sm text-text-2 line-clamp-1">
                  You watched <span className="text-text-1 font-medium">{displayTitle(fw.root)}</span>
                </p>
                <p className="text-sm text-text-1 font-medium line-clamp-1">{displayTitle(fw.related)}</p>
                <div className="flex flex-wrap gap-1.5">
                  <span className="rounded bg-bg-2 px-1.5 py-0.5 text-[11px] text-text-3">
                    {fw.relation_type.replace(/_/g, ' ')}
                  </span>
                  <span className="rounded bg-bg-2 px-1.5 py-0.5 text-[11px] text-text-3">
                    {fw.release_status}
                  </span>
                  {fw.start_date && (
                    <span className="rounded bg-bg-2 px-1.5 py-0.5 text-[11px] text-text-3">
                      {fw.start_date}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Actions */}
            <div className="mt-3 flex gap-2 border-t border-border pt-3">
              <button
                onClick={() => handleAddToPlan(fw)}
                className="rounded-card bg-accent px-3 py-1.5 text-sm font-medium text-text-1 hover:bg-accent-hover"
              >Add to plan</button>
              <button
                onClick={() => handleMute(fw)}
                className="rounded-card border border-border px-3 py-1.5 text-sm text-text-2 hover:bg-bg-2"
              >Mute</button>
              <button
                onClick={() => handleDismiss(fw)}
                className="rounded-card border border-border px-3 py-1.5 text-sm text-text-2 hover:bg-bg-2"
              >Dismiss</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

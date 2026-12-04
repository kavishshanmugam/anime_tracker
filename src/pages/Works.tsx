import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import PosterCard from '@/components/PosterCard'
import EmptyState from '@/components/EmptyState'
import { SkeletonGrid } from '@/components/Skeleton'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { useDubs } from '@/hooks/useDubs'
import { getAnimeById } from '@/lib/anilist'
import { getStaffWorks, getStudioWorks, mergeWorks, type CardMedia, type WorksItem, type WorksSort } from '@/lib/discovery'
import { notInLibrary } from '@/lib/recommend'
import { anilistPath, ensureLocal } from '@/lib/watch'

const SORTS: [WorksSort, string][] = [['POPULARITY_DESC', 'Most popular'], ['START_DATE_DESC', 'Newest']]

interface Loaded { name: string; image: string | null; about: string; items: WorksItem[]; page: number; hasNext: boolean }
// Kept for the session so Back returns to the same list (incl. everything you loaded), like Browse.
const cache = new Map<string, Loaded>()

/** Anime by a studio (/studio/:id) or a voice actor / staff member (/staff/:id). */
export default function Works({ kind }: { kind: 'studio' | 'staff' }) {
  const { id } = useParams<{ id: string }>()
  const numId = Number(id)
  const navigate = useNavigate()
  const { toast } = useToast()
  const { entries, refresh } = useLibrary()
  const dubOf = useDubs()
  const [params, setParams] = useSearchParams()
  const sort: WorksSort = params.get('sort') === 'START_DATE_DESC' ? 'START_DATE_DESC' : 'POPULARITY_DESC'
  const key = `${kind}:${numId}:${sort}`
  const [data, setData] = useState<Loaded | null>(cache.get(key) ?? null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const reqRef = useRef(0)

  const fetchPage = async (p: number, prev: Loaded | null) => {
    const req = ++reqRef.current // a newer request (other id / sort / page) makes this one's answer stale
    setLoading(true)
    setFailed(false)
    try {
      if (!Number.isInteger(numId) || numId <= 0) throw new Error('bad id')
      const res = await (kind === 'studio' ? getStudioWorks : getStaffWorks)(numId, sort, p)
      if (req !== reqRef.current) return
      // A person's voice roles and staff credits are two lists paged side by side → merge roles and keep the whole list in order.
      const next: Loaded = { ...res, items: mergeWorks(prev?.items ?? [], res.items, kind === 'staff' ? sort : undefined), page: p }
      cache.set(key, next)
      setData(next)
    } catch {
      if (req === reqRef.current) setFailed(true)
    } finally {
      if (req === reqRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    const hit = cache.get(key)
    setData(hit ?? null)
    if (hit) { reqRef.current++; setLoading(false); setFailed(false) } else fetchPage(1, null)
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps

  const isNew = useMemo(() => notInLibrary(entries), [entries])

  const addToWatchlist = async (m: CardMedia) => {
    try {
      const localId = await ensureLocal(await getAnimeById(m.id))
      await window.api.db.upsertLibraryEntry({ anime_id: localId, my_status: 'plan_to_watch', progress: 0, source: 'browse' })
      await refresh()
      toast(`Added "${m.title.english ?? m.title.romaji}" to your watchlist`)
    } catch { toast('Failed to add') }
  }

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center gap-4">
        {data?.image && <img src={data.image} alt="" className="h-20 w-20 shrink-0 rounded-full bg-bg-2 object-cover" />}
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-text-3">{data?.about || (kind === 'studio' ? 'Studio' : 'Staff')}</p>
          <h1 className="font-display text-3xl font-black text-text-1">{data?.name ?? (failed ? 'Not available' : 'Loading…')}</h1>
        </div>
        <select value={sort} onChange={e => setParams(e.target.value === 'POPULARITY_DESC' ? {} : { sort: e.target.value }, { replace: true })}
          className="ml-auto rounded-card border border-border bg-bg-1 px-3 py-1.5 text-sm text-text-1">
          {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </div>

      {!data ? (
        failed ? (
          <div className="space-y-3">
            <EmptyState title={`Couldn't load this ${kind === 'studio' ? 'studio' : 'person'}`} description="AniList didn't answer, or it doesn't exist." />
            <div className="flex justify-center">
              <button onClick={() => fetchPage(1, null)} className="rounded-[4px] border border-border px-6 py-2.5 text-sm font-bold uppercase tracking-wide text-text-2 hover:bg-bg-1">Try again</button>
            </div>
          </div>
        ) : <SkeletonGrid count={18} />
      ) : data.items.length === 0 && !data.hasNext ? (
        <EmptyState title="No anime listed" description="AniList has no anime credits here." />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7">
            {data.items.map(({ media: m, role }) => {
              const mine = !isNew(m.id, m.idMal)
              return (
                <PosterCard key={m.id}
                  title={m.title.english ?? m.title.romaji}
                  cover={m.coverImage.extraLarge ?? m.coverImage.large}
                  synopsis={m.description}
                  meta={[m.format ?? '', m.episodes ? `${m.episodes} eps` : '', m.seasonYear ? String(m.seasonYear) : '', m.meanScore ? `★ ${m.meanScore}%` : '']}
                  dub={dubOf(m.idMal, m.status)}
                  subtitle={<>
                    {mine && <span className="text-accent">In your lists</span>}
                    <span className="line-clamp-2">{role ?? (mine ? '' : [m.seasonYear, m.genres.slice(0, 2).join(' · ')].filter(Boolean).join(' · '))}</span>
                  </>}
                  onClick={() => navigate(anilistPath(m.id))}
                  onBookmark={mine ? undefined : () => addToWatchlist(m)}
                  bookmarked={mine}
                />
              )
            })}
          </div>
          {failed && <p className="mt-6 text-center text-sm text-status-dropped">Couldn't load more — try again.</p>}
          {data.hasNext && (
            <div className="mt-8 flex justify-center">
              <button onClick={() => fetchPage(data.page + 1, data)} disabled={loading}
                className="rounded-[4px] border border-border px-6 py-2.5 text-sm font-bold uppercase tracking-wide text-text-2 hover:bg-bg-1 disabled:opacity-50">
                {loading ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}

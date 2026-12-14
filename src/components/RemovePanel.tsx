import { useEffect, useRef, useState } from 'react'
import { useToast } from '@/hooks/useToast'
import { fmtBytes, serverConfigChanged } from '@/lib/server'
import type { ElectronAPI, ServerRemoveOption } from '@/types'

type Removal = Awaited<ReturnType<ElectronAPI['server']['removePlan']>>
export const seasonName = (n: number) => n ? `Season ${n}` : 'Specials'
const files = (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`
const removeLabel = (o: ServerRemoveOption, anime: boolean) =>
  `${o.scope === 'movie' ? 'The movie' : o.scope === 'series' ? (anime ? 'The whole series — every season' : 'The whole show') : seasonName(o.season ?? 0)} — ${files(o.files)}${o.size ? `, ${fmtBytes(o.size)}` : ''}`
export const btn = 'rounded-[4px] px-3 py-1 text-xs font-bold uppercase tracking-wide disabled:opacity-50'
export const quiet = 'rounded-[4px] border border-border px-3 py-1 text-xs font-semibold text-text-2 hover:text-text-1 disabled:opacity-50'

/**
 * "Remove from server": asks the server what is there, the user picks what to delete (nothing is picked for them, Delete
 * stays off until they do), with everything it also takes said, then deletes. Used on the title page (ServerBlock) and
 * on the Server page. `anime`: an anime entry (its seasons are other entries) · `name`: Sonarr / Radarr.
 */
export default function RemovePanel({ animeId, anime, name, onClose, onRemoved }: { animeId: number; anime: boolean; name: string; onClose: () => void; onRemoved: () => void }) {
  const { toast } = useToast()
  const [removal, setRemoval] = useState<Removal | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const cancel = useRef<HTMLButtonElement>(null)
  const shownId = useRef(animeId)
  shownId.current = animeId

  useEffect(() => {
    setRemoval(null); setChoice(null)
    cancel.current?.focus() // never the button that deletes
    const id = animeId
    window.api.server.removePlan(id).catch(() => ({ ok: false as const, reason: 'unreachable' as const, message: `Could not reach ${name}` })).then(r => { if (shownId.current === id) setRemoval(r) })
  }, [animeId]) // eslint-disable-line react-hooks/exhaustive-deps

  const option = removal?.ok && choice !== null ? removal.options[choice] : undefined
  const remove = async () => {
    if (!option) return
    setBusy(true)
    try {
      const r = await window.api.server.remove(animeId, option.scope, option.season)
      toast(r.message)
      serverConfigChanged() // My List's remembered badges are out of date now
      if (r.ok) onRemoved()
    } catch { toast(`Could not reach ${name}`) } finally { setBusy(false) }
  }

  return (
    <div role="alertdialog" aria-label="Remove from server" className="space-y-2 border-t border-border pt-2">
      {!removal && <p className="text-xs text-text-3" role="status">Asking {name} what is there…</p>}
      {removal && !removal.ok && <p className="text-xs text-status-dropped" role="alert">{removal.message}</p>}
      {removal?.ok && (<>
        <p className="text-xs text-text-2">Delete <span className="font-semibold text-text-1">{removal.title}</span> from your server? Choose what to delete:</p>
        <div className="space-y-1">
          {removal.options.map((o, i) => (
            <label key={`${o.scope}${o.season ?? ''}`} className="flex items-center gap-1.5 text-xs text-text-1">
              <input type="radio" name={`server-remove-${animeId}`} className="h-3.5 w-3.5 accent-accent" checked={choice === i} disabled={busy} onChange={() => setChoice(i)} />
              {removeLabel(o, anime)}
            </label>
          ))}
        </div>
        {option && (
          <p className="text-xs font-semibold text-status-dropped">
            This deletes {files(option.files)}{option.size ? ` (${fmtBytes(option.size)})` : ''} of {removal.title}
            {option.scope === 'season' ? ` — ${seasonName(option.season ?? 0).toLowerCase()} —` : option.scope === 'series' ? ' — every season —' : ''} from the server's disk
            {option.scope === 'season' ? `, and ${name} stops watching for that season` : `, and takes it off ${name}'s list`}. It cannot be undone.
          </p>
        )}
        {option?.shared && (
          <p className="text-xs font-semibold text-status-onhold">
            {option.scope === 'series'
              ? `The series on the server is shared by the seasons in your list: their files are deleted too${option.others?.length ? ` — ${option.others.join(', ')}` : ''}.`
              : `This season on the server is — or may be — shared with another entry of your list, whose files are deleted too${option.others?.length ? ` — ${option.others.join(', ')}` : ''}.`}
          </p>
        )}
        {removal.downloading && <p className="text-xs font-semibold text-status-onhold">A download of this title is in progress — when it finishes it will be imported again. Remove it from the queue in {name} if you do not want that.</p>}
        <p className="text-xs text-text-3">Your Home Media list, progress and history are not changed.</p>
      </>)}
      <div className="flex gap-2">
        <button ref={cancel} onClick={onClose} disabled={busy} className={quiet}>Cancel</button>
        <button onClick={remove} disabled={busy || !option} className={`${btn} border border-status-dropped text-status-dropped hover:bg-status-dropped hover:text-white`}>{busy ? 'Deleting…' : 'Delete from server'}</button>
      </div>
    </div>
  )
}

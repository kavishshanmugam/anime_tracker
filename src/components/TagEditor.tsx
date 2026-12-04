import { useEffect, useId, useMemo, useState } from 'react'
import { useLibrary } from '@/hooks/useLibrary'
import { useToast } from '@/hooks/useToast'
import { addTag, cleanTag, hasTag, parseTags, removeTag, renameTag, tagCounts } from '@/lib/library'

/**
 * Your tags / lists for one show in your list: chips you can remove, plus a box to add one (suggests the tags you
 * already use; typing a new name creates it). Renders nothing for a show that isn't in your list.
 */
export default function TagEditor({ animeId, autoFocus, onChange }: {
  animeId: number
  autoFocus?: boolean
  /** Called with the stored value after each change, for pages that keep their own copy of the entry. */
  onChange?: (customTags: string | null) => void
}) {
  const { entries, updateEntry, refresh } = useLibrary()
  const listId = useId()
  const [draft, setDraft] = useState('')
  const item = entries.find(e => e.id === animeId)
  const known = useMemo(() => tagCounts(entries), [entries])
  const missing = !item

  // Just added to your list from another page — the shared library hasn't heard yet.
  useEffect(() => { if (missing) refresh().catch(() => {}) }, [animeId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!item) return null
  const raw = item.entry.custom_tags
  const save = (next: string | null) => { if (next !== raw) { updateEntry(animeId, { custom_tags: next }); onChange?.(next) } }
  const add = () => { if (cleanTag(draft)) save(addTag(raw, draft)); setDraft('') }

  return (
    <div onClick={e => e.stopPropagation()}>
      <div className="mb-1.5 flex flex-wrap gap-1.5 empty:hidden">
        {parseTags(raw).map(tag => (
          <span key={tag} className="flex items-center gap-1 rounded-full bg-bg-2 px-2 py-0.5 text-xs text-text-2">
            {tag}
            <button onClick={() => save(removeTag(raw, tag))} aria-label={`Remove tag ${tag}`} className="text-text-3 hover:text-text-1">&times;</button>
          </span>
        ))}
      </div>
      <input type="text" value={draft} list={listId} autoFocus={autoFocus} maxLength={40}
        placeholder="Add a tag or list and press Enter…"
        onChange={e => setDraft(e.target.value)}
        onKeyDown={e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); add() } }}
        className="w-full rounded-card border border-border bg-bg-0 px-2 py-1 text-sm text-text-1 placeholder:text-text-3 focus:border-accent focus:outline-none" />
      <datalist id={listId}>
        {known.filter(t => !hasTag(raw, t.name)).map(t => <option key={t.name} value={t.name} />)}
      </datalist>
    </div>
  )
}

/** Rename or delete a tag on every show that has it. */
export function TagManager() {
  const { entries, refresh } = useLibrary()
  const { toast } = useToast()
  const tags = useMemo(() => tagCounts(entries), [entries])
  const [editing, setEditing] = useState<{ name: string; to: string } | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  /** Rewrite the tag on each show that carries it; one refresh at the end. */
  const rewrite = async (name: string, to: string | null) => {
    setBusy(true)
    let done = 0, failed = 0
    for (const e of entries.filter(e => hasTag(e.entry.custom_tags, name))) {
      const custom_tags = to ? renameTag(e.entry.custom_tags, name, to) : removeTag(e.entry.custom_tags, name)
      try { await window.api.db.upsertLibraryEntry({ anime_id: e.id, custom_tags }); done++ } catch { failed++ }
    }
    await refresh()
    setBusy(false); setEditing(null); setConfirmDelete(null)
    toast(`${to ? `Renamed "${name}" to "${to}"` : `Deleted "${name}"`} on ${done} ${done === 1 ? 'show' : 'shows'}${failed ? ` · ${failed} failed` : ''}`)
  }

  if (!tags.length) return <p className="text-xs text-text-3">No tags yet — add one from a show's ⋯ menu, or tick some shows and use “Add tag”.</p>
  const btn = 'rounded-[4px] border border-border px-2 py-0.5 text-xs text-text-2 hover:bg-bg-2 disabled:opacity-40'

  return (
    <ul className="basis-full space-y-1">
      {tags.map(t => (
        <li key={t.name} className="flex flex-wrap items-center gap-2 text-sm text-text-1">
          {editing?.name === t.name ? (
            <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); const to = cleanTag(editing.to); if (to && to !== t.name) rewrite(t.name, to); else setEditing(null) }}>
              <input autoFocus value={editing.to} maxLength={40} onChange={e => setEditing({ name: t.name, to: e.target.value })}
                className="rounded-card border border-border bg-bg-0 px-2 py-0.5 text-sm text-text-1 focus:border-accent focus:outline-none" />
              <button type="submit" disabled={busy} className={btn}>Save</button>
              <button type="button" onClick={() => setEditing(null)} className={btn}>Cancel</button>
            </form>
          ) : confirmDelete === t.name ? (
            <>
              <span className="text-text-2">Delete “{t.name}” from {t.count} {t.count === 1 ? 'show' : 'shows'}? The shows stay in your list.</span>
              <button disabled={busy} onClick={() => rewrite(t.name, null)} className={`${btn} border-status-dropped/60 text-status-dropped`}>Yes, delete</button>
              <button onClick={() => setConfirmDelete(null)} className={btn}>Cancel</button>
            </>
          ) : (
            <>
              <span className="rounded-full bg-bg-2 px-2 py-0.5 text-xs text-text-2">{t.name}</span>
              <span className="font-mono text-xs text-text-3">{t.count}</span>
              <button disabled={busy} onClick={() => { setConfirmDelete(null); setEditing({ name: t.name, to: t.name }) }} className={btn}>Rename</button>
              <button disabled={busy} onClick={() => { setEditing(null); setConfirmDelete(t.name) }} className={btn}>Delete</button>
            </>
          )}
        </li>
      ))}
    </ul>
  )
}

// Episode-watched → library update. Progress is per show, never per language:
// watching E1–3 in sub and E4+ in dub is one continuous progress, and finishing in
// either language completes the show.
import type { LibraryEntry, WatchEvent } from '@/types'
import { dayKey } from '@/lib/stats'

export interface ProgressInput {
  entry: Pick<LibraryEntry, 'my_status' | 'progress' | 'started_at' | 'finished_at'> | null
  episode: number
  episodesTotal: number | null | undefined
  now?: Date
}

/**
 * An episode was watched in a player: the history entry, then progress / status / dates. The one path of both players
 * (streaming sites and home server). `total`: the episode count that finishes the title (null = none does), or a
 * function that looks it up — called only after the history entry is written, so a failed lookup cannot lose it.
 * Returns what changed in the library entry.
 */
export async function recordWatched(animeId: number, episode: number, source: WatchEvent['source'], total: number | null | undefined | (() => Promise<number | null | undefined>)): Promise<Partial<LibraryEntry> | null> {
  await window.api?.db.addWatchEvent({ anime_id: animeId, episode, source, watched_at: new Date().toISOString() })
  const entry = await window.api?.db.getLibraryEntry(animeId)
  const update = progressAfterWatching({ entry, episode, episodesTotal: typeof total === 'function' ? await total() : total })
  if (update) await window.api?.db.upsertLibraryEntry({ anime_id: animeId, ...(entry ? {} : { source: 'in-app' }), ...update })
  return update
}

/**
 * An episode is really playing: a title you had not started (or had shelved) becomes Watching right away. Both players.
 * Returns true when the entry was changed.
 */
export async function recordStarted(animeId: number, now = new Date()): Promise<boolean> {
  const entry = await window.api?.db.getLibraryEntry(animeId)
  if (entry && !['plan_to_watch', 'on_hold', 'dropped'].includes(entry.my_status)) return false
  await window.api?.db.upsertLibraryEntry({
    anime_id: animeId, my_status: 'watching', last_watched_at: now.toISOString(),
    ...(entry ? {} : { source: 'in-app', progress: 0 }), ...(entry?.started_at ? {} : { started_at: dayKey(now) }),
  })
  return true
}

/** Library fields to update after watching `episode`, or null if nothing changes. */
export function progressAfterWatching({ entry, episode, episodesTotal, now = new Date() }: ProgressInput): Partial<LibraryEntry> | null {
  const iso = now.toISOString()
  const day = dayKey(now) // local day, like the Stats page and the year in review
  const progress = entry?.progress ?? 0
  const finished = !!episodesTotal && episode >= episodesTotal
  // Rewatching an earlier episode doesn't move progress back.
  if (episode <= progress && !(finished && entry?.my_status !== 'completed')) return { last_watched_at: iso }
  const update: Partial<LibraryEntry> = { progress: Math.max(progress, episode), last_watched_at: iso }
  if (!entry || entry.my_status === 'plan_to_watch' || entry.my_status === 'on_hold' || entry.my_status === 'dropped') update.my_status = 'watching'
  if (!entry?.started_at) update.started_at = day
  if (finished) {
    update.my_status = 'completed'
    update.finished_at = entry?.finished_at && entry.my_status === 'completed' ? entry.finished_at : day
  }
  return update
}

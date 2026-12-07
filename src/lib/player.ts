// Pure logic for the Watch page (no DOM, no IPC) — covered by scripts/test-player.ts.

// ---------- Watched ----------

/** An episode counts as watched once this share of it has played (both players: the sites' and the home server's). */
export const WATCHED_AT = 0.85
export const isWatched = (time: number, duration: number): boolean => duration > 0 && time / duration > WATCHED_AT
/** Past this share the saved "resume here" position is dropped: next time the episode starts from the beginning (both players). */
export const RESUME_DONE_AT = 0.92
export const resumeDone = (time: number, duration: number): boolean => duration > 0 && time / duration > RESUME_DONE_AT
/** Seconds an episode has to have played before a title you had not started becomes Watching (both players). */
/**
 * Home-server player: a stream failed in <video> — is the server asked once more, for a real conversion?
 * Yes when what failed still carried the file's own picture: the file as it is, or a converted stream in which the
 * video was only copied (HEVC with AC3 sound, say — if this PC cannot decode that HEVC after all, it has to be
 * converted). No when the picture was already converted, or when this was tried before.
 */
export const retryConverted = (stream: { mode: 'direct' | 'transcode'; converting?: { video: boolean } }, tried: boolean): boolean =>
  !tried && (stream.mode === 'direct' || stream.converting?.video === false)

export const STARTED_AFTER = 20

// ---------- "Still watching?" ----------

/** ponytail: fixed at 3 episodes — turn it into a setting if anyone asks. */
export const STILL_WATCHING_AFTER = 3

/** Count of episodes that auto-advanced in a row with no input from you. Any input starts over. */
export const bingeStep = (count: number, event: 'auto' | 'input'): number => (event === 'input' ? 0 : count + 1)

/** After `limit` hands-off episodes the next auto-advance is replaced by a "Still watching?" prompt. */
export const shouldAskStillWatching = (count: number, limit = STILL_WATCHING_AFTER): boolean => count >= limit

// ---------- Sleep timer ----------

export type SleepTimer = { mode: 'off' } | { mode: 'episode' } | { mode: 'time'; until: number }
export type SleepChoice = 'off' | 'episode' | number // number = minutes
export const SLEEP_CHOICES: SleepChoice[] = ['off', 'episode', 15, 30, 60]

export const startSleep = (choice: SleepChoice, now: number): SleepTimer =>
  choice === 'off' || choice === 'episode' ? { mode: choice } : { mode: 'time', until: now + choice * 60_000 }

/** Should it fire now? `episodeEnded` = the video has reached its end. */
export const sleepDue = (t: SleepTimer, now: number, episodeEnded: boolean): boolean =>
  t.mode === 'time' ? now >= t.until : t.mode === 'episode' && episodeEnded

/** Seconds left on a timed sleep (null for off / end-of-episode). */
export const sleepRemaining = (t: SleepTimer, now: number): number | null =>
  t.mode === 'time' ? Math.max(0, Math.ceil((t.until - now) / 1000)) : null

export const sleepChoiceLabel = (c: SleepChoice): string => (c === 'off' ? 'Off' : c === 'episode' ? 'End of this episode' : `${c} minutes`)

// ---------- Filler / recap tag ----------

/** `filler` / `recap` come from Jikan via episodes.getEpisodeFlags (absent = not flagged or not known). */
export const episodeTag = (meta: unknown): 'Filler' | 'Recap' | null => {
  const m = meta as { filler?: boolean; recap?: boolean } | null | undefined
  return m?.filler === true ? 'Filler' : m?.recap === true ? 'Recap' : null
}

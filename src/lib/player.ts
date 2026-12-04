// Pure logic for the Watch page (no DOM, no IPC) — covered by scripts/test-player.ts.

// ---------- "Still watching?" ----------

/** ponytail: fixed at 3 episodes — turn it into a setting if anyone asks. */
export const STILL_WATCHING_AFTER = 3

/** Count of episodes that auto-advanced in a row with no input from you. Any input starts over. */
export const bingeStep = (count: number, event: 'auto' | 'input'): number => (event === 'input' ? 0 : count + 1)

/** After `limit` hands-off episodes the next auto-advance is replaced by a "Still watching?" prompt. */
export const shouldAskStillWatching = (count: number, limit = STILL_WATCHING_AFTER): boolean => count >= limit

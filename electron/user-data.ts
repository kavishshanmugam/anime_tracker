// The app was called Senpai: its data (library database, backups, settings, the key that unlocks the saved API keys
// in "Local State", the player's cookies) lived in %APPDATA%\senpai. Home Media keeps its own in %APPDATA%\Home Media
// and, the first time it starts, COPIES the old folder there. The old folder is never changed or deleted: it stays as
// a backup (and keeps an un-upgraded Senpai working).
import fs from 'fs'
import path from 'path'

export const LEGACY_DIR_NAME = 'senpai'
export const DIR_NAME = 'Home Media'

type Io = Pick<typeof fs, 'existsSync' | 'cpSync' | 'renameSync' | 'rmSync'>

/**
 * The folder to use as userData. `newDir` when it already exists (copied before, or a fresh install); else a copy of
 * `oldDir` made under a temporary name and renamed into place only when complete, so a copy cut short (app closed,
 * a file in use, disk full) leaves no `newDir` and is simply tried again at the next start. Until a copy succeeds the
 * old folder itself is used, never an empty new one. With no old folder: `newDir` (created by Electron on first use).
 */
export function pickUserData(oldDir: string, newDir: string, io: Io = fs, log: (msg: string) => void = console.log): string {
  if (io.existsSync(newDir) || !io.existsSync(oldDir)) return newDir
  const tmp = `${newDir}.copying`
  try {
    io.rmSync(tmp, { recursive: true, force: true }) // a copy left half-done by an earlier start
    // Chromium's 'lockfile' only says "a copy is running" and is held open by a running Senpai: not copied.
    // ponytail: a Senpai still running during the copy could be writing; the installer closes it before an upgrade.
    io.cpSync(oldDir, tmp, { recursive: true, filter: src => path.basename(src) !== 'lockfile' })
    io.renameSync(tmp, newDir)
    log(`[user-data] copied ${oldDir} to ${newDir} (the old folder is kept as a backup)`)
    return newDir
  } catch (e) {
    try { io.rmSync(tmp, { recursive: true, force: true }) } catch { /* next start */ }
    log(`[user-data] could not copy ${oldDir} (${e instanceof Error ? e.message : e}); using it in place this time`)
    return oldDir
  }
}

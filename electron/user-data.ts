// The app was called Senpai: its data (library database, backups, settings, the key that unlocks the saved API keys
// in "Local State", the player's cookies) lived in %APPDATA%\senpai. Home Media keeps its own in %APPDATA%\Home Media
// and, the first time it starts, COPIES the old folder there. The old folder is never changed or deleted: it stays as
// a backup (and keeps an un-upgraded Senpai working). Folders this code gives up on are renamed aside, never deleted.
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

export const LEGACY_DIR_NAME = 'senpai'
export const DIR_NAME = 'Home Media'
/** Written into the copy last: a `Home Media` folder without it is an unfinished copy and is never used. */
export const MARKER = 'migrated.json'
const OWNER = '.copy-owner' // in the temporary folder: which start is copying (pid, time)

export interface Marker {
  from: string
  dbSize: number | null
  dbMtimeMs: number | null
  copiedAt: string
  /** "Keep this one" was chosen for the old library as it was at this time (see oldLibraryChanged). */
  keptMtimeMs?: number
  /** "Use the newer Senpai library" was chosen: the next start puts this folder aside and copies again. */
  recopy?: boolean
  /** An existing Home Media profile kept as it was (not copied by this code). */
  adopted?: boolean
}

export type Picked =
  | { dir: string; status: 'fresh' }                     // no old folder: a new install
  | { dir: string; status: 'ready'; marker: Marker }     // copied before (or by another start just now)
  | { dir: string; status: 'copied'; marker: Marker }    // copied now
  | { dir: string; status: 'fallback'; error: string }   // could not copy: the old folder is used in place
  | { dir: string; status: 'busy' }                      // another start is still copying: this one should quit

export interface Io {
  fs: Pick<typeof fs, 'existsSync' | 'cpSync' | 'renameSync' | 'rmSync' | 'mkdirSync' | 'readFileSync' | 'writeFileSync' | 'statSync' | 'copyFileSync'>
  alive: (pid: number) => boolean
  sleep: (ms: number) => void
  now: () => number
  pid: number
  log: (msg: string) => void
  /** How long a start waits for another start's copy before giving up (ms). */
  waitMs: number
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e: any) { return e?.code === 'EPERM' } }
export const defaultIo = (): Io => ({ fs, alive: isAlive, sleep: sleepSync, now: Date.now, pid: process.pid, log: console.log, waitMs: 180_000 })

// Chromium's caches: rebuilt on their own, and ~90% of the folder's size. Not copied.
const CACHES = new Set(['Cache', 'Code Cache', 'GPUCache', 'Shared Dictionary', 'GrShaderCache', 'ShaderCache'])
const isCache = (name: string) => CACHES.has(name) || /^Dawn.*Cache$/.test(name)
/** Copied: everything but the lock file of a running Senpai and the caches (top level and Partitions/<name>/). */
export function copyFilter(oldDir: string, src: string): boolean {
  const parts = path.relative(oldDir, src).split(path.sep)
  if (parts[parts.length - 1] === 'lockfile') return false
  if (parts.length >= 1 && isCache(parts[0])) return false
  if (parts[0] === 'Partitions' && parts.length >= 3 && isCache(parts[2])) return false
  return true
}

/** Library changed in Senpai after the copy, and not already answered with "Keep this one" for that version. */
export function oldLibraryChanged(marker: Marker, old: { size: number; mtimeMs: number } | null): boolean {
  if (!old || marker.adopted || marker.dbMtimeMs == null) return false
  if (old.mtimeMs <= marker.dbMtimeMs && old.size === marker.dbSize) return false
  return marker.keptMtimeMs !== old.mtimeMs
}

const numOrNull = (v: unknown) => v === null || (typeof v === 'number' && Number.isFinite(v))
/** A marker as written by this file, or null (missing, unreadable, or not that shape: the folder counts as unfinished). */
export function parseMarker(v: unknown): Marker | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const m = v as Record<string, unknown>
  if (typeof m.from !== 'string' || !m.from || typeof m.copiedAt !== 'string' || Number.isNaN(Date.parse(m.copiedAt))) return null
  if (!numOrNull(m.dbSize) || !numOrNull(m.dbMtimeMs)) return null
  if (m.keptMtimeMs !== undefined && !numOrNull(m.keptMtimeMs)) return null
  if (m.recopy !== undefined && typeof m.recopy !== 'boolean') return null
  if (m.adopted !== undefined && typeof m.adopted !== 'boolean') return null
  return { from: m.from, dbSize: m.dbSize as number | null, dbMtimeMs: m.dbMtimeMs as number | null, copiedAt: m.copiedAt,
    ...(typeof m.keptMtimeMs === 'number' ? { keptMtimeMs: m.keptMtimeMs } : {}), ...(m.recopy ? { recopy: true } : {}), ...(m.adopted ? { adopted: true } : {}) }
}
export function readMarker(dir: string, io: Pick<Io, 'fs'> = { fs }): Marker | null {
  try { return parseMarker(JSON.parse(io.fs.readFileSync(path.join(dir, MARKER), 'utf8'))) } catch { return null }
}
export function writeMarker(dir: string, m: Marker, io: Pick<Io, 'fs'> = { fs }) {
  io.fs.writeFileSync(path.join(dir, MARKER), JSON.stringify(m, null, 1))
}

/** Rename a folder out of the way with a time stamp (never deleted: it may hold the only copy of something). */
function putAside(dir: string, why: string, io: Io): string {
  const to = `${dir}.${why}-${new Date(io.now()).toISOString().replace(/[:.]/g, '-')}`
  io.fs.renameSync(dir, to)
  io.log(`[user-data] moved ${dir} aside to ${to}`)
  return to
}

/** A real library file: not empty, and starts with SQLite's header. */
function hasLibrary(p: string, io: Io): boolean {
  try { return io.fs.statSync(p).size > 0 && io.fs.readFileSync(p).subarray(0, 16).toString('latin1') === 'SQLite format 3\0' } catch { return false }
}

interface Snap { size: number; mtimeMs: number; hash: string }
const sha = (io: Io, p: string) => crypto.createHash('sha256').update(io.fs.readFileSync(p)).digest('hex')
const snap = (io: Io, p: string): Snap => { const st = io.fs.statSync(p); return { size: st.size, mtimeMs: st.mtimeMs, hash: sha(io, p) } }
/**
 * The library file is copied as one consistent snapshot: the source is unchanged (size, time, sha256) from before to
 * after the copy and the copy's sha256 equals it. sql.js writes the whole file at once, so that proves the copy is
 * not torn by a Senpai writing at the same moment. One retry after a short wait; null = no library to copy.
 */
function copyDb(src: string, dst: string, io: Io, copyAll: () => void): Snap | null {
  if (!io.fs.existsSync(src)) { copyAll(); return null }
  for (let attempt = 0; ; attempt++) {
    const before = snap(io, src)
    if (attempt === 0) copyAll(); else io.fs.copyFileSync(src, dst)
    const after = snap(io, src)
    const same = after.size === before.size && after.mtimeMs === before.mtimeMs && after.hash === before.hash
    if (same && io.fs.existsSync(dst) && sha(io, dst) === before.hash) return before
    if (attempt >= 1) throw new Error('the library (senpai.db) kept changing while it was copied — is Senpai still open?')
    io.sleep(1000)
  }
}

/**
 * The folder to use as userData. Copies `oldDir` to `newDir` once, safely against two starts at the same time:
 * - the temporary folder `<newDir>.copying` is the lock (mkdir without recursive: only one start creates it), with the
 *   owner's pid in it. A start that finds it held waits for the finished folder (`busy` after waitMs, folders left
 *   alone). The lock is taken over only when its owner process is gone (or it never got an owner file in a minute),
 *   never because of its age: a long copy is not stolen.
 * - senpai.db is copied as a checked snapshot (copyDb), the marker is written last, then the folder is renamed into
 *   place. A `newDir` without the marker is unfinished: put aside, and copied again.
 * - a failure uses the old folder in place (`fallback`, with the error) and is retried at the next start.
 */
export function pickUserData(oldDir: string, newDir: string, io: Io = defaultIo()): Picked {
  const f = io.fs
  if (!f.existsSync(oldDir)) return { dir: newDir, status: 'fresh' }
  const tmp = `${newDir}.copying`
  const deadline = io.now() + io.waitMs
  for (;;) {
    if (f.existsSync(newDir)) {
      const m = readMarker(newDir, io)
      if (m && !m.recopy) return { dir: newDir, status: 'ready', marker: m }
      if (f.existsSync(tmp)) { /* another start is replacing it: wait below */ }
      else if (!m && hasLibrary(path.join(newDir, 'senpai.db'), io)) {
        // Not one of our copies (those only appear complete, with the marker): a Home Media profile in use. Kept as
        // it is, never copied over; no source recorded, so "the old library changed" is never asked for it.
        const adopted: Marker = { from: oldDir, dbSize: null, dbMtimeMs: null, copiedAt: new Date(io.now()).toISOString(), adopted: true }
        try { writeMarker(newDir, adopted, io) } catch { /* still used; asked again next start */ }
        return { dir: newDir, status: 'ready', marker: adopted }
      } else {
        // Asked to copy again, or no library in it (empty, only Local State ...): put aside, then copied from Senpai.
        try { putAside(newDir, m?.recopy ? 'replaced' : 'incomplete', io) } catch (e) { return fail(e) }
        continue
      }
    }
    try {
      f.mkdirSync(tmp) // the lock
    } catch (e: any) {
      if (e?.code !== 'EEXIST') return fail(e)
      let owner: { pid?: number } = {}
      try { owner = JSON.parse(f.readFileSync(path.join(tmp, OWNER), 'utf8')) } catch { /* being written, or its start died at once */ }
      // ponytail: a dead owner whose pid was reused by another process looks alive: this start waits, gives up
      // ("busy") and the next start tries again. Comparing process start times would need a native call.
      const stale = owner.pid != null ? !io.alive(owner.pid) : statAge(tmp, io) > 60_000
      if (stale) { try { putAside(tmp, 'stale', io) } catch { /* another start took it first */ } continue }
      if (io.now() > deadline) { io.log('[user-data] another start is still copying; giving up'); return { dir: newDir, status: 'busy' } }
      io.sleep(250)
      continue
    }
    return copy()
  }

  function fail(e: unknown): Picked {
    const error = e instanceof Error ? e.message : String(e)
    io.log(`[user-data] could not copy ${oldDir} (${error}); using it in place this time`)
    return { dir: oldDir, status: 'fallback', error }
  }

  function copy(): Picked {
    try {
      f.writeFileSync(path.join(tmp, OWNER), JSON.stringify({ pid: io.pid, time: io.now() }))
      const db = copyDb(path.join(oldDir, 'senpai.db'), path.join(tmp, 'senpai.db'), io,
        () => f.cpSync(oldDir, tmp, { recursive: true, filter: src => copyFilter(oldDir, src) }))
      const marker: Marker = { from: oldDir, dbSize: db?.size ?? null, dbMtimeMs: db?.mtimeMs ?? null, copiedAt: new Date(io.now()).toISOString() }
      f.rmSync(path.join(tmp, OWNER), { force: true })
      writeMarker(tmp, marker, io)
      f.renameSync(tmp, newDir)
      io.log(`[user-data] copied ${oldDir} to ${newDir} (the old folder is kept as a backup)`)
      return { dir: newDir, status: 'copied', marker }
    } catch (e) {
      try { f.rmSync(tmp, { recursive: true, force: true }) } catch { /* next start: its owner is gone, so it is put aside */ }
      return fail(e)
    }
  }
}

function statAge(p: string, io: Io): number {
  try { return io.now() - io.fs.statSync(p).mtimeMs } catch { return 0 }
}

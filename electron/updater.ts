// Update check against GitHub Releases — no auto-update library, and nothing is ever installed without a click
// in Settings plus a native confirmation. The installer is NOT code-signed: what protects the download is HTTPS to
// GitHub-only hosts, the size (and SHA-256, when GitHub publishes one) from the release, and the user's confirmation.
import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import fs from 'fs'
import path from 'path'
import crypto from 'node:crypto'

const RELEASE_URL = 'https://api.github.com/repos/kavishshanmugam/anime_tracker/releases/latest'
const MAX_BYTES = 300 * 1024 * 1024
const MAX_HOPS = 5
const STALL_MS = 30_000

// ---- Pure helpers (tested in scripts/test-stats.ts) ----

/** 'v1.2.3', '1.2.3-beta.1', '1.2.3+build' → parts; anything else → null. */
export function parseVersion(tag: unknown): { core: number[]; pre: string[] } | null {
  if (typeof tag !== 'string') return null
  const m = /^v?(\d{1,9})\.(\d{1,9})\.(\d{1,9})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(tag.trim())
  return m ? { core: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split('.') : [] } : null
}

/** Semver order: negative / 0 / positive like a sort comparator, or null when either side is not a version. */
export function compareVersions(a: unknown, b: unknown): number | null {
  const x = parseVersion(a), y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i]
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length // a release is newer than its pre-releases
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i]
    if (p === undefined) return -1
    if (q === undefined) return 1
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q)
    if (pn && qn) { if (+p !== +q) return +p - +q }
    else if (pn !== qn) return pn ? -1 : 1 // numeric identifiers sort before words
    else if (p !== q) return p < q ? -1 : 1
  }
  return 0
}

/** True only when both are valid versions and `latest` is strictly newer. */
export const isNewer = (latest: unknown, current: unknown) => (compareVersions(latest, current) ?? 0) > 0

/** Hosts an installer may be fetched from (every redirect hop is checked): github.com and *.githubusercontent.com, HTTPS, default port. */
export function isAllowedDownloadUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  let u: URL
  try { u = new URL(raw) } catch { return false }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return false
  // Exact host or a real subdomain: "github.com.evil.com" and "evilgithubusercontent.com" match neither.
  return u.hostname === 'github.com' || u.hostname.endsWith('.githubusercontent.com')
}

/** A release asset's name as a safe local file name ('Senpai.Setup.1.2.0.exe'), or null if it is not a usable .exe name. */
export function safeAssetName(name: unknown): string | null {
  if (typeof name !== 'string' || name.length > 255) return null
  const base = name.split(/[\\/]/).pop()!.replace(/[^A-Za-z0-9._ -]/g, '_').slice(-120).replace(/^[. -]+/, '')
  if (!/^[A-Za-z0-9_][A-Za-z0-9._ -]*\.exe$/i.test(base)) return null
  if (/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(base)) return null // Windows device names
  return base
}

export interface Installer { name: string; url: string; size: number; sha256: string | null }

/** The installer among a release's assets. ponytail: first usable .exe wins — attach exactly one installer per release. */
export function pickInstaller(assets: unknown): Installer | null {
  if (!Array.isArray(assets)) return null
  for (const a of assets) {
    const name = safeAssetName(a?.name)
    if (!name || !isAllowedDownloadUrl(a.browser_download_url)) continue
    if (!Number.isInteger(a.size) || a.size <= 0 || a.size > MAX_BYTES) continue
    const digest = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(a.digest) : null
    // .href = the URL exactly as the check above parsed it, so what is fetched is what was checked.
    return { name, url: new URL(a.browser_download_url).href, size: a.size, sha256: digest ? digest[1].toLowerCase() : null }
  }
  return null
}

/**
 * Downloads the installer into a fresh folder under `tempRoot` and returns the file path.
 * Redirects are followed by hand so every hop is checked against isAllowedDownloadUrl; the size must match the
 * release's (which is capped at 300 MB) and so must the SHA-256 when GitHub published one.
 */
export async function download(t: Installer, tempRoot: string, onProgress: (received: number, total: number) => void = () => {}): Promise<string> {
  const ctl = new AbortController()
  let timer = setTimeout(() => ctl.abort(), STALL_MS)
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), STALL_MS) } // abort when nothing arrives for 30 s
  let dir: string | null = null, fd: number | null = null
  try {
    let url = t.url, res: Response
    for (let hop = 0; ; hop++) {
      if (hop > MAX_HOPS) throw new Error('Too many redirects')
      if (!isAllowedDownloadUrl(url)) throw new Error('The download was redirected somewhere that is not GitHub')
      res = await fetch(url, { headers: { 'User-Agent': 'Senpai' }, redirect: 'manual', signal: ctl.signal })
      alive()
      if (res.status < 300 || res.status >= 400) break
      const location = res.headers.get('location')
      await res.body?.cancel().catch(() => {})
      if (!location) throw new Error('Redirect without a destination')
      url = new URL(location, url).href
    }
    if (res.status !== 200 || !res.body) throw new Error(`Download failed (HTTP ${res.status})`)
    const length = Number(res.headers.get('content-length'))
    if (length && length !== t.size) throw new Error('Download size does not match the release')

    dir = fs.mkdtempSync(path.join(tempRoot, 'senpai-update-'))
    const file = path.join(dir, t.name)
    fd = fs.openSync(file, 'wx')
    const hash = crypto.createHash('sha256')
    let received = 0, lastReport = 0
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      alive()
      received += chunk.length
      if (received > t.size) throw new Error('Download is larger than the release says')
      hash.update(chunk)
      fs.writeSync(fd, chunk) // ponytail: sync writes of network-sized chunks; switch to a stream if the UI ever stutters
      if (Date.now() - lastReport > 200) { lastReport = Date.now(); onProgress(received, t.size) }
    }
    if (received !== t.size) throw new Error('Download is incomplete')
    if (t.sha256 && hash.digest('hex') !== t.sha256) throw new Error('Download does not match the checksum GitHub published')
    fs.closeSync(fd); fd = null
    return file
  } catch (e: any) {
    if (fd !== null) try { fs.closeSync(fd) } catch { /* */ }
    if (dir) try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* */ }
    throw e?.name === 'AbortError' ? new Error('Download stalled') : e
  } finally {
    clearTimeout(timer)
  }
}

// ---- Main-process state + IPC ----

export interface UpdateState {
  current: string
  latest: string | null
  /** `latest` is newer than `current`. */
  available: boolean
  /** The release has an installer we are willing to download. */
  canInstall: boolean
  /** Release notes as written (Markdown source). Plain text: render as text, never as HTML. */
  notes: string
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'error'
  message?: string
  progress?: { received: number; total: number }
  checkedAt?: number
}

let state: UpdateState = { current: '', latest: null, available: false, canInstall: false, notes: '', status: 'idle' }
let installer: Installer | null = null
let downloaded: { version: string; file: string } | null = null
let getWindow: () => BrowserWindow | null = () => null

function set(patch: Partial<UpdateState>): UpdateState {
  state = { ...state, ...patch }
  const win = getWindow()
  if (win && !win.isDestroyed()) win.webContents.send('update:state', state)
  return state
}

const busy = () => state.status === 'checking' || state.status === 'downloading'

async function check(): Promise<UpdateState> {
  if (busy()) return state
  set({ status: 'checking', message: undefined })
  try {
    // redirect: 'error' — the API answers directly; a redirect (e.g. the repo was renamed) counts as "could not check".
    const res = await fetch(RELEASE_URL, {
      headers: { 'User-Agent': 'Senpai', Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    })
    if (res.status === 404) throw new Error('No release has been published yet')
    if (res.status === 403 || res.status === 429) throw new Error('GitHub is rate-limiting update checks; try again later')
    if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`)
    const release: any = await res.json()
    if (!parseVersion(release?.tag_name)) throw new Error('The latest release has no version tag')
    const latest = String(release.tag_name).trim().replace(/^v/, '')
    const available = isNewer(latest, state.current)
    installer = available ? pickInstaller(release.assets) : null
    return set({
      status: available && downloaded?.version === latest ? 'ready' : 'idle',
      latest, available, canInstall: !!installer, checkedAt: Date.now(),
      notes: typeof release.body === 'string' ? release.body.replace(/\r\n/g, '\n').slice(0, 20_000) : '',
    })
  } catch (e: any) {
    // Offline, no release yet, rate-limited…: never a dialog. The Settings block shows the message; what was known before stays.
    const message = e instanceof TypeError || e?.name === 'TimeoutError' || e?.name === 'AbortError' ? 'Could not reach GitHub' : String(e?.message ?? e)
    return set({ status: 'error', message, checkedAt: Date.now() })
  }
}

async function install(): Promise<UpdateState> {
  const target = installer, version = state.latest
  if (busy() || !state.available || !target || !version) return state
  try {
    if (downloaded?.version !== version || !fs.existsSync(downloaded.file)) {
      set({ status: 'downloading', message: undefined, progress: { received: 0, total: target.size } })
      const file = await download(target, app.getPath('temp'), (received, total) => set({ progress: { received, total } }))
      downloaded = { version, file }
    }
    set({ status: 'ready', progress: undefined })
    const options = {
      type: 'question' as const, buttons: ['Install and close Senpai', 'Not now'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'Senpai update', message: `Install Senpai ${version}?`,
      detail: `The installer was downloaded from GitHub to:\n${downloaded.file}\n\nIt is not code-signed, so Windows may show a SmartScreen warning. Senpai will close and the installer will start.`,
    }
    const win = getWindow()
    const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    if (response !== 0) return state
    const failure = await shell.openPath(downloaded.file)
    if (failure) throw new Error(failure)
    app.quit()
    return state
  } catch (e: any) {
    return set({ status: 'error', progress: undefined, message: `Update failed: ${String(e?.message ?? e)}` })
  }
}

export function initUpdater(win: () => BrowserWindow | null): void {
  getWindow = win
  state.current = app.getVersion()
  ipcMain.handle('update:state', () => state)
  ipcMain.handle('update:check', () => check())
  ipcMain.handle('update:install', () => install())
  // One quiet check shortly after start-up; test runs (SENPAI_NO_SOURCE_CHECKS) stay off the network.
  if (!process.env.SENPAI_NO_SOURCE_CHECKS) setTimeout(() => { check() }, 15_000)
}

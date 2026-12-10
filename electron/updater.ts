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

/** A release asset's name as a safe local file name ('Home Media.Setup.1.2.0.exe'), or null if it is not a usable .exe name. */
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
    // A checksum we cannot read is not the same as no checksum: skip the asset rather than quietly verify by size only.
    const digest = a.digest == null ? null : parseDigest(a.digest)
    if (a.digest != null && !digest) continue
    // .href = the URL exactly as the check above parsed it, so what is fetched is what was checked.
    return { name, url: new URL(a.browser_download_url).href, size: a.size, sha256: digest }
  }
  return null
}

/** GitHub's asset `digest` ('sha256:<64 hex>') → lower-case hex, or null for anything else. */
export function parseDigest(digest: unknown): string | null {
  const m = typeof digest === 'string' ? /^sha256:([0-9a-fA-F]{64})$/.exec(digest) : null
  return m ? m[1].toLowerCase() : null
}

/** A folder name this module created with mkdtemp ('senpai-update-' + 6 characters) — the only thing clean-up may delete. */
export const isUpdateTempDir = (name: unknown) => typeof name === 'string' && /^senpai-update-[A-Za-z0-9]{6}$/.test(name)

/** Best-effort removal of left-over download folders directly inside `tempRoot` (real folders only, never links). */
export function removeOldDownloads(tempRoot: string): void {
  try {
    for (const entry of fs.readdirSync(tempRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isUpdateTempDir(entry.name)) continue
      try { fs.rmSync(path.join(tempRoot, entry.name), { recursive: true, force: true }) } catch { /* in use: next start */ }
    }
  } catch { /* no temp folder */ }
}

/** The file on disk still has the size (and SHA-256, when one is known) of the installer that was downloaded. */
export function fileMatches(file: string, t: Pick<Installer, 'size' | 'sha256'>): boolean {
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    if (fs.fstatSync(fd).size !== t.size) return false
    if (!t.sha256) return true
    const hash = crypto.createHash('sha256'), buf = Buffer.alloc(1 << 20)
    for (let n: number; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) hash.update(buf.subarray(0, n))
    return hash.digest('hex') === t.sha256
  } catch { return false } finally { if (fd !== null) try { fs.closeSync(fd) } catch { /* */ } }
}

/**
 * Downloads the installer into a fresh folder under `tempRoot` and returns the file path.
 * Redirects are followed by hand so every hop is checked against isAllowedDownloadUrl; the size must match the
 * release's (which is capped at 300 MB) and so must the SHA-256 when GitHub published one.
 */
export async function download(
  t: Installer, tempRoot: string, onProgress: (received: number, total: number) => void = () => {}, cancel?: AbortSignal,
): Promise<string> {
  const ctl = new AbortController()
  let timer = setTimeout(() => ctl.abort(), STALL_MS)
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), STALL_MS) } // abort when nothing arrives for 30 s
  let dir: string | null = null, fd: number | null = null
  // Synchronous, so that cancelling while the app quits still removes the partial file before the process ends.
  const discard = () => {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* */ } fd = null }
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* */ } dir = null }
  }
  const onCancel = () => { ctl.abort(); discard() }
  cancel?.addEventListener('abort', onCancel)
  try {
    if (cancel?.aborted) throw new Error('Download cancelled')
    let url = t.url, res: Response
    for (let hop = 0; ; hop++) {
      if (hop > MAX_HOPS) throw new Error('Too many redirects')
      if (!isAllowedDownloadUrl(url)) throw new Error('The download was redirected somewhere that is not GitHub')
      res = await fetch(url, { headers: { 'User-Agent': 'Home Media' }, redirect: 'manual', signal: ctl.signal })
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
      if (fd === null) break // cancelled between chunks
      alive()
      received += chunk.length
      if (received > t.size) throw new Error('Download is larger than the release says')
      hash.update(chunk)
      fs.writeSync(fd, chunk) // ponytail: sync writes of network-sized chunks; switch to a stream if the UI ever stutters
      if (Date.now() - lastReport > 200) { lastReport = Date.now(); onProgress(received, t.size) }
    }
    if (fd === null) throw new Error('Download cancelled')
    if (received !== t.size) throw new Error('Download is incomplete')
    if (t.sha256 && hash.digest('hex') !== t.sha256) throw new Error('Download does not match the checksum GitHub published')
    fs.closeSync(fd); fd = null
    return file
  } catch (e: any) {
    discard()
    throw cancel?.aborted ? new Error('Download cancelled') : e?.name === 'AbortError' ? new Error('Download stalled') : e
  } finally {
    clearTimeout(timer)
    cancel?.removeEventListener('abort', onCancel)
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
let downloaded: { version: string; file: string; installer: Installer } | null = null
/** Set while a download runs; aborting it also deletes the partial file. */
let cancelDownload: AbortController | null = null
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
      headers: { 'User-Agent': 'Home Media', Accept: 'application/vnd.github+json' }, redirect: 'error', signal: AbortSignal.timeout(10_000),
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
      cancelDownload = new AbortController()
      try {
        const file = await download(target, app.getPath('temp'), (received, total) => set({ progress: { received, total } }), cancelDownload.signal)
        downloaded = { version, file, installer: target }
      } finally { cancelDownload = null }
    }
    set({ status: 'ready', progress: undefined })
    const options = {
      type: 'question' as const, buttons: ['Install and close Home Media', 'Not now'], defaultId: 1, cancelId: 1, noLink: true,
      title: 'Home Media update', message: `Install Home Media ${version}?`,
      detail: `The installer was downloaded from GitHub to:\n${downloaded.file}\n\nIt is not code-signed, so Windows may show a SmartScreen warning. Home Media will close and the installer will start.`,
    }
    const win = getWindow()
    const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    if (response !== 0) return state
    // The file sat in the temp folder while the dialog was open (or since an earlier "Not now"): check it again
    // right before running it. ponytail: a swap in the instant between this check and the launch is not covered.
    if (!fileMatches(downloaded.file, downloaded.installer)) {
      try { fs.rmSync(path.dirname(downloaded.file), { recursive: true, force: true }) } catch { /* */ }
      downloaded = null
      throw new Error('the downloaded installer changed on disk and was deleted. Download it again.')
    }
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
  // Downloads from earlier runs are never reused (what was downloaded is only remembered in memory): clear them out.
  // (Not from a second instance on its way out: the folder could be the first instance's download in progress.)
  if (app.hasSingleInstanceLock()) removeOldDownloads(app.getPath('temp'))
  // Quitting mid-download: stop it and delete the partial file. (A finished installer that is about to run is not touched.)
  app.on('before-quit', () => cancelDownload?.abort())
  // One quiet check shortly after start-up; test runs (SENPAI_NO_SOURCE_CHECKS) stay off the network.
  if (!process.env.SENPAI_NO_SOURCE_CHECKS) setTimeout(() => { check() }, 15_000)
}

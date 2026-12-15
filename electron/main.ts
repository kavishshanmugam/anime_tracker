import { isTrailerFrame } from './trailer'
import { app, BrowserWindow, dialog, globalShortcut, ipcMain, session, shell } from 'electron'
import path from 'path'
import fs from 'fs'
import { initDatabase, registerAllHandlers, getAppState, setAppState, backupDatabase, flushSave, recoveryNote } from './database'
import { registerStreamHandlers, guardWebview, getEngine, flushStreamState, STREAM_PARTITION } from './stream-resolver'
import { registerAccountHandlers, flushPendingPushes } from './accounts'
import { initUpdater } from './updater'
import { registerTmdbHandlers } from './tmdb'
import { loadConfig, registerServerHandlers } from './home-server'
import { registerPlayHandlers, streamHeaders } from './jellyfin-play'
import { registerSpaceHandlers } from './server-space'
import { registerWatchHandlers } from './server-watch'
import { registerListHandlers } from './server-list'
import { pickUserData, oldLibraryChanged, writeMarker, LEGACY_DIR_NAME, DIR_NAME, type Picked } from './user-data'

const isDev = !app.isPackaged

// The old name of the test switch keeps working; HOME_MEDIA_NO_SOURCE_CHECKS=1 is the same thing.
if (process.env.HOME_MEDIA_NO_SOURCE_CHECKS) process.env.SENPAI_NO_SOURCE_CHECKS = '1'

// userData is pinned to %APPDATA%\Home Media (copied from the old %APPDATA%\senpai once; see user-data.ts) before
// anything uses it — the single-instance lock below included. Only when started as this app (package name; Electron
// prefers a productName when one is set) with Electron's default folder: a profile set by whoever started us (a
// test launcher calling app.setPath first, or a script run as "Electron") is left alone.
// Installed builds only: a dev run (npm run dev) keeps Electron's own folder and never copies the real library.
let picked: Picked | null = null
{
  const appData = app.getPath('appData'), name = app.getName()
  if (app.isPackaged && (name === 'home-media' || name === DIR_NAME) && path.resolve(app.getPath('userData')) === path.resolve(appData, name)) {
    picked = pickUserData(path.join(appData, LEGACY_DIR_NAME), path.join(appData, DIR_NAME))
    // Another start is still copying (two starts at once): this one says so and leaves (migrationQuestions). It must
    // not create the Home Media folder (Chromium's profile, the single-instance lock) under the copying start.
    const dir = picked.status === 'busy' ? path.join(app.getPath('temp'), 'home-media-waiting') : picked.dir
    app.setPath('userData', dir)
    app.setPath('sessionData', dir) // cookies, Local Storage: the same folder (Electron's default, made explicit)
  }
}

/**
 * After start-up, before the library is opened: says when the copy failed (once per error), and asks once when the
 * old Senpai library changed after it was copied. "Use the newer" restarts the app, which then copies again.
 */
async function migrationQuestions(): Promise<'quit' | void> {
  if (!picked) return
  if (picked.status === 'busy') {
    await dialog.showMessageBox({ type: 'info', title: 'Home Media', buttons: ['OK'], message: 'Home Media is still copying your data from Senpai',
      detail: 'Try again in a minute. (Another start of Home Media is copying it; nothing was changed by this one.)' })
    app.exit(0)
    return 'quit'
  }
  if (picked.status === 'fallback') {
    const seen = path.join(app.getPath('appData'), `${DIR_NAME}.copy-failed.txt`) // not in the old folder: that stays untouched
    let last = ''; try { last = fs.readFileSync(seen, 'utf8') } catch { /* first time */ }
    if (last !== picked.error) {
      await dialog.showMessageBox({
        type: 'warning', title: 'Home Media', buttons: ['OK'],
        message: 'Your library could not be copied to the Home Media folder',
        detail: `Home Media is using your old Senpai folder for now:\n${picked.dir}\n\nDo NOT delete that folder and do not uninstall anything. The copy is tried again at the next start.\n\nError: ${picked.error}`,
      })
      try { fs.writeFileSync(seen, picked.error) } catch { /* shown again next time */ }
    }
    return
  }
  if (picked.status !== 'ready') return
  const marker = picked.marker, oldDb = path.join(marker.from, 'senpai.db')
  let st: fs.Stats | null = null; try { st = fs.statSync(oldDb) } catch { /* old folder gone */ }
  if (!oldLibraryChanged(marker, st)) return
  const { response } = await dialog.showMessageBox({
    type: 'question', title: 'Home Media', buttons: ['Use the newer Senpai library', 'Keep this one'], defaultId: 1, cancelId: 1,
    message: 'Your old Senpai library changed after it was copied',
    detail: `Senpai was used after its library was copied to Home Media (${marker.copiedAt.slice(0, 10)}).\n\n` +
      'Use the newer Senpai library: Home Media restarts and copies it again; the current Home Media folder is kept, renamed, not deleted.\n' +
      'Keep this one: Home Media keeps what it has, and does not ask again for this Senpai library.',
  })
  if (response === 0) { writeMarker(picked.dir, { ...marker, recopy: true }); app.relaunch(); app.exit(0); return 'quit' }
  writeMarker(picked.dir, { ...marker, keptMtimeMs: st!.mtimeMs })
}

// Single instance lock: a second start only brings the first window forward ('second-instance' there) and leaves
// before any of its own start-up (whenReady below) runs — it must never open, back up or write the library.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) app.exit(0)

let mainWindow: BrowserWindow | null = null

function getWasmPath(): string {
  if (isDev) {
    return path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  }
  return path.join(process.resourcesPath, 'sql-wasm.wasm')
}

function getDbPath(): string {
  return path.join(app.getPath('userData'), 'senpai.db')
}


function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    frame: true,
    autoHideMenuBar: true,
    backgroundColor: '#0f0f0f',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  })

  // `--tv` (a PC on a TV): full screen from the start, and the page is told with ?tv=1 (TV mode for this run, src/lib/tv.ts).
  const tv = process.argv.includes('--tv')
  if (tv) mainWindow.setFullScreen(true)
  const withTv = (url: string) => tv ? `${url}${url.includes('?') ? '&' : '?'}tv=1` : url

  // ponytail: check if vite dev server is running, else load built files
  const distPath = path.join(__dirname, '..', 'dist', 'index.html')
  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(withTv(process.env.VITE_DEV_SERVER_URL))
  } else if (fs.existsSync(distPath)) {
    mainWindow.loadFile(distPath, tv ? { query: { tv: '1' } } : undefined)
  } else if (isDev) {
    mainWindow.loadURL(withTv('http://localhost:5173'))
    mainWindow.webContents.openDevTools()
  } else {
    mainWindow.loadFile(distPath, tv ? { query: { tv: '1' } } : undefined)
  }

  // Webviews: no preload/node, sandboxed, forced into the hardened streaming
  // partition, and the initial src must be a domain that passed the safety gate.
  mainWindow.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    delete webPreferences.preload
    webPreferences.nodeIntegration = false
    webPreferences.contextIsolation = true
    webPreferences.sandbox = true
    // NOTE: don't enable nodeIntegrationInSubFrames — with a sandboxed webview it crashes Electron
    // (FATAL NOTREACHED) as soon as a page embeds a cross-origin player iframe. The playback controller
    // is injected into subframes by the main process instead (stream-resolver inVideoFrame).
    webPreferences.nodeIntegrationInSubFrames = false
    params.partition = STREAM_PARTITION
    // Fails closed: no safety engine (not started, or failed to) → no webview at all.
    const engine = getEngine()
    if (!engine || (params.src && !engine.isAllowedNavigation(params.src))) {
      console.warn(`[security] refused webview for unvetted URL ${params.src}${engine ? '' : ' (no safety engine)'}`)
      event.preventDefault()
    }
  })

  // External links (window.open / target=_blank) open in the system browser, never in-app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url).catch(() => {})
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    // The window (which has the preload API) only ever shows the app itself: its own page (the built index.html, any
    // hash route) or, in development, another path on the exact dev-server origin. Compared as parsed URLs — a prefix
    // test would also let "http://localhost.evil.com" or any other local file through.
    const appUrl = mainWindow?.webContents.getURL() ?? ''
    if (url.split('#')[0] === appUrl.split('#')[0]) return
    try {
      const to = new URL(url), own = new URL(appUrl)
      if (isDev && own.protocol === 'http:' && to.origin === own.origin) return // file: origins are "null", hence the protocol test
    } catch { /* unparsable → blocked */ }
    event.preventDefault()
  })

  mainWindow.on('closed', () => {
    globalShortcut.unregisterAll()
    mainWindow = null
  })
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return
  guardWebview(contents)
  // Ctrl+K inside the player opens the command palette too: the app window never sees keys typed in a webview.
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || !(input.control || input.meta) || input.alt || input.key.toLowerCase() !== 'k') return
    event.preventDefault()
    mainWindow?.webContents.focus()
    mainWindow?.webContents.send('open-palette')
  })
})

app.whenReady().then(async () => {
  if (!gotLock) return
  // A question that fails (a broken marker, a dialog error) must not stop the app: it just is not asked this time.
  if (await migrationQuestions().catch(e => { console.error('[user-data]', e) }) === 'quit') return
  // Opening the library also backs it up (a usable file only, not twice the same: database.ts backupDatabase), and an
  // unusable file is moved aside for the newest good backup (said below, once the window is up).
  try {
    await initDatabase(getWasmPath(), getDbPath())
  } catch (e) {
    dialog.showErrorBox('Home Media - Database Error', `Failed to initialize database:\n${e}`)
    app.quit()
    return
  }
  // The app's own window asks for nothing but full screen (the player): every other permission request is refused.
  // ponytail: no Content-Security-Policy yet — the image / trailer hosts are many; add one with a live test pass.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'))
  registerAllHandlers(ipcMain)
  registerStreamHandlers(getAppState, setAppState)
  registerAccountHandlers(backupDatabase)
  const servers = registerServerHandlers(registerTmdbHandlers(), () => mainWindow?.webContents.send('server:changed'))
  const play = registerPlayHandlers(servers, { handle: (channel, fn) => ipcMain.handle(channel, fn), openExternal: url => shell.openExternal(url) })
  // Removing watched titles from the home server by itself: asked a little after start and then every hour while the
  // app is open. runClean does nothing (and asks nothing) unless it is switched on in Settings, a server is set up
  // and its last run (saved) was a day or more ago.
  const { runClean } = registerSpaceHandlers(servers, { handle: (channel, fn) => ipcMain.handle(channel, fn) })
  // What a run removed is told to the window (a toast and a notification): nothing is deleted without being said.
  const clean = () => { runClean().then(list => { if (list.length) mainWindow?.webContents.send('server:cleaned', list) }).catch(() => {}) }
  setTimeout(clean, 2 * 60_000)
  setInterval(clean, 3_600_000)
  // "Ready to watch" notifications for what was asked of the server: a catch-up shortly after start (what arrived while
  // the app was closed), then every five minutes. Windows shows an app's toasts only under its AppUserModelID (the
  // installer's shortcuts carry the appId).
  if (process.platform === 'win32') app.setAppUserModelId('com.senpai.anime-tracker')
  const { checkReady } = registerWatchHandlers(servers, {
    handle: (channel, fn) => ipcMain.handle(channel, fn),
    open: animeId => {
      if (!mainWindow || mainWindow.isDestroyed()) return
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show(); mainWindow.focus()
      mainWindow.webContents.send('app:open', `/anime/${animeId}`)
    },
  })
  setTimeout(checkReady, 30_000)
  setInterval(checkReady, 5 * 60_000)
  // My List's rolling downloads (next episodes as you watch; Jellyfin's played flags read at the same cadence): a
  // catch-up shortly after start, then every five minutes. Nothing is asked unless Sonarr is set up and a title was added through My List.
  const { rollAll } = registerListHandlers(servers, { handle: (channel, fn) => ipcMain.handle(channel, fn), jellyfin: play.seriesEpisodes })
  setTimeout(rollAll, 45_000)
  setInterval(rollAll, 5 * 60_000)
  // Playing from Jellyfin: the app window's <video> asks for key-less stream addresses, and the key is added here, as a
  // header, only to a media request of that window for a video stream on exactly the saved Jellyfin address
  // (streamHeaders: the whole rule, with its tests). The player webviews live in their own session and never pass through this.
  session.defaultSession.webRequest.onBeforeSendHeaders((details, done) => {
    let headers: Record<string, string> | null = null
    try { headers = streamHeaders(details, mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : null, loadConfig) } catch { /* sent as it is */ }
    // The poster cards' trailer preview (a youtube-nocookie embed frame of this window): YouTube refuses an embed that
    // arrives without a Referer, and the app's file:// page sends none. Only that frame's own request gets one.
    if (!headers && isTrailerFrame(details) && details.webContentsId === mainWindow?.webContents.id) headers = { ...details.requestHeaders, Referer: 'https://www.youtube-nocookie.com/' }
    done({ requestHeaders: headers ?? details.requestHeaders })
  })
  ipcMain.handle('app:setFullscreen', (_e, on: boolean) => { mainWindow?.setFullScreen(!!on) })
  // Window background follows the app theme (bg-0 of each palette in src/lib/theme.ts); the renderer sends the
  // resolved theme. nativeTheme.themeSource is deliberately left alone: it would change prefers-color-scheme for
  // every web contents (the player webview included) and the title bar, which keeps following Windows.
  // ponytail: the choice lives in the renderer's localStorage, so the window is still created dark; a light-theme
  // user can see a dark frame for a moment at launch. Mirror the choice into app_state if that ever matters.
  ipcMain.handle('app:setTheme', (_e, theme: unknown) => {
    if (theme !== 'dark' && theme !== 'light') return
    mainWindow?.setBackgroundColor(theme === 'dark' ? '#0F1113' : '#F4F5F7')
  })
  // Keyboard media keys → the Watch page. They are global shortcuts, so they're held only while a Watch page
  // is open AND the Home Media window has focus (in the background your music player keeps them), and released
  // when the page closes, reloads or crashes, or the app quits.
  const mediaKeys = { MediaPlayPause: 'playpause', MediaNextTrack: 'next', MediaPreviousTrack: 'previous' }
  let mediaKeysWanted = false
  const applyMediaKeys = () => {
    const on = mediaKeysWanted && !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()
    for (const [accelerator, key] of Object.entries(mediaKeys)) {
      globalShortcut.unregister(accelerator)
      if (on) globalShortcut.register(accelerator, () => mainWindow?.webContents.send('media-key', key))
    }
  }
  ipcMain.handle('app:setMediaKeys', (_e, on: boolean) => { mediaKeysWanted = on === true; applyMediaKeys() })
  createWindow()
  const dropMediaKeys = () => { mediaKeysWanted = false; applyMediaKeys() }
  mainWindow?.on('focus', applyMediaKeys)
  mainWindow?.on('blur', applyMediaKeys)
  mainWindow?.webContents.on('render-process-gone', dropMediaKeys)
  mainWindow?.webContents.on('did-start-navigation', (_e, _url, isInPlace, isMainFrame) => { if (isMainFrame && !isInPlace) dropMediaKeys() }) // a reload; hash routes are in-place
  initUpdater(() => mainWindow)
  if (recoveryNote) dialog.showMessageBox({ type: 'warning', title: 'Home Media', buttons: ['OK'], message: 'Your library file was damaged', detail: recoveryNote }).catch(() => {})
})

// Quitting: what is still waiting is written first — AniList / MAL pushes (a few seconds at most), then the library file.
let quitting = false
app.on('before-quit', event => {
  globalShortcut.unregisterAll()
  flushStreamState()
  if (!gotLock || quitting) return
  quitting = true
  event.preventDefault()
  flushPendingPushes(3000).catch(() => {}).finally(() => {
    try { flushSave() } catch (e) { console.error('[db] could not save on quit:', e) }
    app.quit()
  })
})
app.on('will-quit', () => { if (gotLock) try { flushSave() } catch { /* tried in before-quit already */ } })

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('activate', () => {
  if (mainWindow === null) createWindow()
})

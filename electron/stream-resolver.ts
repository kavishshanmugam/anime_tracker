import { app, BrowserWindow, ipcMain, nativeImage, net, session, webContents } from 'electron'
import path from 'path'
import { PLAYER_HOOK_SOURCE } from './player-hook'
import { SourceEngine } from './sources/engine'
import { setFetchImpl, getJson } from './sources/http'
import { hostOf } from './sources/domain'
import { pngFromDataUrl, rectInTop, savePng, screenshotFileName, type Box } from './screenshot'

// IPC glue between the renderer and the SourceEngine, plus hardening of the
// 'persist:streaming' session used by the player <webview>.

const ANISKIP_BASE = 'https://api.aniskip.com/v2'
export const STREAM_PARTITION = 'persist:streaming'
const HEALTH_INTERVAL = 20 * 60_000

let engine: SourceEngine | null = null
export function getEngine() { return engine }

interface SkipTime { type: 'op' | 'ed' | 'recap' | 'mixed-op' | 'mixed-ed'; startTime: number; endTime: number }

async function fetchSkipTimes(malId: number, ep: number, duration?: number): Promise<SkipTime[]> {
  const len = Math.round(duration ?? 1440)
  const result = await getJson<{ found: boolean; results: { skipType: string; interval: { startTime: number; endTime: number } }[] }>(
    `${ANISKIP_BASE}/skip-times/${malId}/${ep}?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed&episodeLength=${len}`)
  if (!result?.found || !result.results) return []
  return result.results.map(r => ({ type: r.skipType as SkipTime['type'], startTime: r.interval.startTime, endTime: r.interval.endTime }))
}

function broadcast(channel: string, payload: unknown) {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send(channel, payload)
}

/** Lock down the player session: ad blocking, no downloads, no permissions, no popups. */
function hardenStreamingSession() {
  const ses = session.fromPartition(STREAM_PARTITION)
  // Playback controller (speed + adaptive quality) in every frame, before page scripts.
  const preload = path.join(__dirname, 'stream-preload.js')
  const anySes = ses as any
  if (typeof anySes.registerPreloadScript === 'function') anySes.registerPreloadScript({ type: 'frame', filePath: preload })
  else anySes.setPreloads([preload])
  // Electron adds "<app name>/<version>" (home-media, formerly senpai) and "Electron/<version>": both are taken out.
  const appName = app.getName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  ses.setUserAgent(ses.getUserAgent().replace(new RegExp(`\\s?(Electron|senpai|home-media|${appName})/\\S+`, 'gi'), ''))

  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, cb) => {
    const host = hostOf(details.url)
    if (engine?.isAdHost(host)) return cb({ cancel: true })
    // Never load plain-HTTP top-level documents in the player.
    if (details.resourceType === 'mainFrame' && details.url.startsWith('http:')) return cb({ cancel: true })
    cb({})
  })

  ses.on('will-download', (event, item) => {
    // Read details first; preventDefault() alone cancels it (calling item.cancel() as well is invalid).
    let detail = ''
    try { detail = item.getFilename() || hostOf(item.getURL()) } catch { /* */ }
    event.preventDefault()
    broadcast('stream:blocked', { kind: 'download', detail })
  })

  // Only fullscreen (for the video player) is granted. No notifications, camera, location, clipboard, etc.
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'fullscreen'))
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'fullscreen')
}

/** Guard every <webview>: top-level navigation must stay on vetted domains. */
export function guardWebview(contents: Electron.WebContents) {
  contents.setWindowOpenHandler(({ url }) => {
    broadcast('stream:blocked', { kind: 'popup', detail: hostOf(url) || url })
    return { action: 'deny' }
  })
  const guard = (event: Electron.Event, url: string, isMainFrame = true) => {
    if (!isMainFrame || !engine) return
    if (!engine.isAllowedNavigation(url)) {
      event.preventDefault()
      broadcast('stream:blocked', { kind: 'navigation', detail: hostOf(url) || url })
    }
  }
  // Newer Electron passes details on the event; older versions as positional args.
  contents.on('will-navigate', (e: any, url: string) => guard(e, e?.url ?? url, e?.isMainFrame ?? true))
  contents.on('will-redirect', (e: any, url: string, _inPlace: boolean, isMainFrame: boolean) => guard(e, e?.url ?? url, e?.isMainFrame ?? isMainFrame))
}

function streamWebview(wcId: number): Electron.WebContents | null {
  const wc = webContents.fromId(wcId)
  if (!wc || wc.isDestroyed() || wc.getType() !== 'webview' || wc.session !== session.fromPartition(STREAM_PARTITION)) return null
  return wc
}

// Only committed, live http(s) frames — scripting a frame that's mid-navigation or detached is unsafe.
const liveFrames = (wc: Electron.WebContents) => [wc.mainFrame, ...wc.mainFrame.framesInSubtree.filter(f => f !== wc.mainFrame)]
  .filter(f => !(f as any).detached && /^https?:/.test(f.url))
const timed = <R>(p: Promise<R>) => Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), 3000))])

/** Run `script` in the first frame of the player webview that has a <video>
 *  (players usually live in cross-origin iframes the renderer can't reach). */
async function inVideoFrame<T>(wcId: number, script: string, userGesture = false, onFrame?: (f: Electron.WebFrameMain) => void): Promise<T | null> {
  const wc = streamWebview(wcId)
  if (!wc) return null
  for (const f of liveFrames(wc)) {
    try {
      // Install the controller lazily if the preload didn't run in this frame.
      const has = await timed(f.executeJavaScript(
        `(() => { if (!document.querySelector('video')) return false; if (!window.__senpai) { ${PLAYER_HOOK_SOURCE} } return !!window.__senpai })()`))
      if (!has) continue
      const r = await timed(f.executeJavaScript(script, userGesture))
      if (r !== null && r !== undefined) { onFrame?.(f); return r as T }
    } catch { /* frame gone or detached */ }
  }
  return null
}

// ---- "Video only": pin whatever holds the video over the whole webview, hiding the page around it ----
// ponytail: plain CSS pin (position:fixed + neutralised ancestor transforms). A page that keeps its player in a
// shadow root or re-parents it constantly won't pin — then nothing is changed. Upgrade path: per-site rules.
const VO_PIN_FN = `function(el){
  el.setAttribute('data-senpai-vo','');
  for (var a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) a.setAttribute('data-senpai-vo-up','');
  if (!document.getElementById('senpai-vo-style')) {
    var s = document.createElement('style'); s.id = 'senpai-vo-style';
    s.textContent = 'html,body{overflow:hidden!important}' +
      '[data-senpai-vo-up]{transform:none!important;filter:none!important;backdrop-filter:none!important;perspective:none!important;contain:none!important;will-change:auto!important;z-index:2147483647!important}' +
      '[data-senpai-vo]{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;z-index:2147483647!important;background:#000!important}';
    document.documentElement.appendChild(s);
  }
}`
export const VO_CLEAR = `(() => {
  document.querySelectorAll('[data-senpai-vo],[data-senpai-vo-up]').forEach(e => { e.removeAttribute('data-senpai-vo'); e.removeAttribute('data-senpai-vo-up') })
  const s = document.getElementById('senpai-vo-style'); if (s) s.remove()
  return true
})()`
// The parent can't see into a cross-origin child frame, so the child says hello and the parent pins the <iframe> it came from.
export const voListen = (token: string) => `(() => {
  const pin = ${VO_PIN_FN}
  const on = e => {
    if (e.data !== ${JSON.stringify(token)}) return
    const f = [...document.querySelectorAll('iframe')].find(f => f.contentWindow === e.source)
    if (!f) return
    removeEventListener('message', on); pin(f)
  }
  addEventListener('message', on); setTimeout(() => removeEventListener('message', on), 3000)
  return true
})()`
export const VO_PINNED = `new Promise(r => { let n = 0; const t = setInterval(() => {
  const ok = !!document.querySelector('[data-senpai-vo]'); if (ok || ++n > 10) { clearInterval(t); r(ok) } }, 100) })`
export const VO_PIN_VIDEO = `(() => {
  const v = document.querySelector('video'); if (!v) return false
  let box = v.closest('.jwplayer, .plyr, .video-js') || v.parentElement
  if (!box || box === document.body || box === document.documentElement) box = v
  ;(${VO_PIN_FN})(box); return true
})()`

/** Turn "video only" on/off for the player webview. Returns whether the video is pinned now.
 *  Fails safe: if the frame holding the video can't be found or pinned, every change is undone. */
// One at a time per webview, in the order requested: an "on" still searching for the video can never
// finish after (and undo) a later "off".
// A request identical to the one already waiting (the periodic re-apply) joins it, so the queue can't grow.
const voQueue = new Map<number, { on: boolean; started: boolean; p: Promise<boolean> }>()
export function videoOnly(wcId: number, on: boolean): Promise<boolean> {
  const tail = voQueue.get(wcId)
  if (tail && tail.on === on && !tail.started) return tail.p
  const go = () => { entry.started = true; return applyVideoOnly(wcId, on) }
  const entry = { on, started: false, p: (tail?.p ?? Promise.resolve(false)).then(go, go) }
  voQueue.set(wcId, entry)
  entry.p.finally(() => { if (voQueue.get(wcId) === entry) voQueue.delete(wcId) }).catch(() => {})
  return entry.p
}
async function applyVideoOnly(wcId: number, on: boolean): Promise<boolean> {
  const wc = streamWebview(wcId)
  if (!wc) return false
  const frames = liveFrames(wc)
  const run = (f: Electron.WebFrameMain, script: string) => timed(f.executeJavaScript(script)).catch(() => null)
  const clear = () => Promise.all(frames.map(f => run(f, VO_CLEAR)))
  if (!on) { await clear(); return false }
  let frame: Electron.WebFrameMain | null = null
  for (const f of frames) if (await run(f, `!!document.querySelector('video')`)) { frame = f; break }
  // Cheap path for the periodic re-apply: still pinned. With nested iframes the top-level pin survives a middle
  // frame reloading (server switch) while the inner one is lost, so "still pinned" also means the video's own
  // frame fills the webview.
  if (await run(wc.mainFrame, `!!document.querySelector('[data-senpai-vo]')`)) {
    if (!frame || frame === wc.mainFrame) return true // no video right now (loading): keep the pin for when it's back
    const size = (f: Electron.WebFrameMain) => run(f, `[innerWidth, innerHeight]`) as Promise<number[] | null>
    const [top, inner] = await Promise.all([size(wc.mainFrame), size(frame)])
    if (top && inner && Math.abs(top[0] - inner[0]) <= 2 && Math.abs(top[1] - inner[1]) <= 2) return true
  }
  await clear()
  if (!frame) return false
  if (frame === wc.mainFrame) return !!(await run(frame, VO_PIN_VIDEO))
  const token = `senpai-vo-${Math.random().toString(36).slice(2)}`
  for (let c = frame; c.parent; c = c.parent) {
    await run(c.parent, voListen(token))
    await run(c, `(() => { parent.postMessage(${JSON.stringify(token)}, '*'); return true })()`)
    if (!(await run(c.parent, VO_PINNED))) { await clear(); return false }
  }
  return true
}

type PlayerCommand =
  | { type: 'state'; prefs?: { rate?: number; mode?: 'max' | 'auto'; subs?: { on?: boolean; lang?: string }; audio?: 'sub' | 'dub'; flags?: { autoplay?: boolean; autoSkip?: boolean } } }
  | { type: 'rate'; rate: number }
  | { type: 'quality'; mode: 'max' | 'auto' | 'manual'; index?: number }
  | { type: 'seek'; time: number }
  | { type: 'fullscreen' }
  | { type: 'videoOnly'; on: boolean }
  | { type: 'pip' }
  | { type: 'pause' }
  | { type: 'playpause' }

function playerScript(cmd: PlayerCommand): string | null {
  switch (cmd?.type) {
    case 'state': {
      const rate = Number(cmd.prefs?.rate)
      const lang = String(cmd.prefs?.subs?.lang ?? 'en').replace(/[^\w -]/g, '').slice(0, 20) || 'en'
      const prefs = {
        rate: Number.isFinite(rate) ? Math.min(4, Math.max(0.25, rate)) : 1,
        mode: cmd.prefs?.mode === 'auto' ? 'auto' : 'max',
        subs: { on: cmd.prefs?.subs?.on !== false, lang },
        audio: cmd.prefs?.audio === 'dub' ? 'dub' : 'sub',
        flags: { autoplay: cmd.prefs?.flags?.autoplay !== false, autoSkip: cmd.prefs?.flags?.autoSkip === true },
      }
      return `window.__senpai.state(${JSON.stringify(prefs)})`
    }
    case 'rate': {
      const rate = Number(cmd.rate)
      if (!Number.isFinite(rate)) return null
      return `window.__senpai.setRate(${Math.min(4, Math.max(0.25, rate))})`
    }
    case 'quality': {
      const mode = ['max', 'auto', 'manual'].includes(cmd.mode) ? cmd.mode : 'max'
      const index = Math.max(0, Math.floor(Number(cmd.index) || 0))
      return `window.__senpai.setQuality(${JSON.stringify(mode)}, ${index})`
    }
    case 'seek': {
      const t = Number(cmd.time)
      if (!Number.isFinite(t) || t < 0) return null
      return `window.__senpai.seek(${t})`
    }
    case 'fullscreen': return `window.__senpai.fullscreen()`
    case 'pip': return `window.__senpai.pip()`
    case 'pause': return `window.__senpai.playPause(true)`
    case 'playpause': return `window.__senpai.playPause(false)`
  }
  return null
}

/** Content boxes of the <iframe>s around `frame`, innermost first, each in its parent's coordinates (null if one
 *  can't be found). Same hello-from-the-child trick as "video only": a parent can't look into a cross-origin child. */
async function iframeChain(frame: Electron.WebFrameMain): Promise<Box[] | null> {
  const both = <A>(a: Promise<A>, b: Promise<unknown>) => Promise.all([a, b]).then(([v]) => v)
  const token = JSON.stringify(`senpai-box-${Math.random().toString(36).slice(2)}`)
  const boxes: Box[] = []
  for (let c = frame; c.parent; c = c.parent) {
    const box = await both(timed(c.parent.executeJavaScript(`new Promise(done => {
      const stop = v => { removeEventListener('message', on); clearTimeout(t); done(v) }
      const on = e => {
        if (e.data !== ${token}) return
        const f = [...document.querySelectorAll('iframe')].find(f => f.contentWindow === e.source)
        if (!f) return
        const r = f.getBoundingClientRect()
        stop({ x: r.left + f.clientLeft, y: r.top + f.clientTop, w: f.clientWidth, h: f.clientHeight })
      }
      const t = setTimeout(() => stop(null), 1500)
      addEventListener('message', on)
    })`) as Promise<Box | null>).catch(() => null), (async () => {
      // the listener above is installed by the time this round-trip to the child frame lands; sent twice to be safe
      for (let i = 0; i < 2; i++) { await c.executeJavaScript(`(() => { parent.postMessage(${token}, '*'); return true })()`).catch(() => null); await new Promise(r => setTimeout(r, 300)) }
    })())
    if (!box) return null
    boxes.push(box)
  }
  return boxes
}

/** Save the current video frame as "<show> - E<ep> - <mm.ss>.png" in `dir` (which only the main process chooses).
 *  The frame is drawn to a canvas inside the video's own frame; when that canvas is tainted (cross-origin video
 *  without CORS) the video's on-screen box is captured from the app window instead (`via: 'capture'`), or — if
 *  that box can't be worked out — the whole player area (`via: 'page'`). `meta.view` is where the webview sits in
 *  the app window; it only ever selects a region of our own window. */
export async function takeScreenshot(wcId: number, meta: { show?: unknown; ep?: unknown; view?: Box }, dir: string): Promise<{ ok: boolean; path?: string; via?: 'frame' | 'capture' | 'page'; message?: string }> {
  const wc = streamWebview(wcId)
  let frame: Electron.WebFrameMain | null = null
  const shot = wc ? await inVideoFrame<{ time?: number; rect?: Box; dataUrl?: string; error?: string }>(wcId, 'window.__senpai.screenshot()', false, f => { frame = f }) : null
  if (!wc || !shot) return { ok: false, message: 'No video is playing yet' }
  try {
    let png = pngFromDataUrl(shot.dataUrl)
    // The bytes come from a third-party page: decode and re-encode so only a real image is ever written.
    if (png) { const decoded = nativeImage.createFromBuffer(png); png = decoded.isEmpty() ? null : decoded.toPNG() }
    let via: 'frame' | 'capture' | 'page' = 'frame'
    if (!png) {
      // Captured from the app window (the webview is one more box around the video), at window resolution,
      // with whatever is drawn over the video at that moment.
      const host = wc.hostWebContents
      const win = host && BrowserWindow.fromWebContents(host)
      if (!host || !win || !meta?.view) return { ok: false, message: shot.error || 'This video blocks frame grabs' }
      const [w, h] = win.getContentSize()
      const chain = frame ? await iframeChain(frame) : null
      const rect = (chain && rectInTop(shot.rect, [...chain, meta.view], { w, h })) || null
      const whole = rect ? null : rectInTop({ x: 0, y: 0, w: meta.view.w, h: meta.view.h }, [meta.view], { w, h })
      if (!rect && !whole) return { ok: false, message: shot.error || 'This video blocks frame grabs' }
      via = rect ? 'capture' : 'page'
      // ponytail: one retry — capturePage sometimes fails on its first call ("UnknownVizError") on slow machines.
      const grab = () => host.capturePage((rect ?? whole)!)
      const img = await grab().catch(() => new Promise(r => setTimeout(r, 500)).then(grab))
      if (img.isEmpty()) return { ok: false, message: shot.error || 'Could not capture the video' }
      png = img.toPNG()
    }
    return { ok: true, via, path: savePng(dir, screenshotFileName(meta?.show, meta?.ep, shot.time), png) }
  } catch (e: any) {
    return { ok: false, message: String(e?.message ?? e) }
  }
}

/** Commands that need user activation in the page (fullscreen, PiP) or may start playback (seek) — never the state poll. */
const GESTURE: PlayerCommand['type'][] = ['fullscreen', 'seek', 'pip', 'playpause']
export function playerCommand(wcId: number, cmd: PlayerCommand) {
  if (cmd?.type === 'videoOnly') return videoOnly(wcId, cmd.on === true)
  const script = playerScript(cmd)
  return script ? inVideoFrame(wcId, script, GESTURE.includes(cmd.type)) : null
}

export function registerStreamHandlers(getAppState: (key: string) => string | null, setAppState: (key: string, value: string) => void) {
  setFetchImpl((url, init) => net.fetch(url, init as any))
  engine = new SourceEngine({ get: getAppState, set: setAppState })
  hardenStreamingSession()

  // Background maintenance: manifest refresh, safety checks, health, discovery.
  const tick = async () => {
    try { await engine!.refreshManifest() } catch { /* */ }
    try { await engine!.healthTick() } catch (e) { console.error('[sources] health tick failed', e) }
  }
  // ponytail: SENPAI_NO_SOURCE_CHECKS=1 (UI test runs) keeps the app from contacting any streaming site in the background.
  if (!process.env.SENPAI_NO_SOURCE_CHECKS) {
    setTimeout(tick, 4000)
    setInterval(tick, HEALTH_INTERVAL)
  }

  let pending: ReturnType<typeof setTimeout> | null = null
  engine.onChange(() => {
    if (pending) return
    pending = setTimeout(() => { pending = null; broadcast('stream:stateChanged', null) }, 300)
  })

  const e = engine
  ipcMain.handle('stream:resolveEpisode', (_ev, title: string, ep: number, opts?: { titleEn?: string; providerId?: string; excludeOrigins?: string[]; audio?: 'sub' | 'dub'; anilistId?: number }) =>
    e.resolveEpisode(title, ep, opts ?? {}))
  ipcMain.handle('stream:prefetch', (_ev, title: string, titleEn?: string) => { e.prefetch(title, titleEn).catch(() => {}) })
  ipcMain.handle('stream:cancelPrefetch', (_ev, title: string) => e.cancelPrefetch(title))
  ipcMain.handle('stream:learnFromUrl', (_ev, title: string, url: string, ep: number) => e.learnFromUrl(title, url, ep))
  ipcMain.handle('stream:reportFailure', (_ev, url: string, reason: string) => e.reportFailure(url, reason))
  ipcMain.handle('stream:clearCache', (_ev, title?: string) => e.clearCache(title))
  ipcMain.handle('stream:getSkipTimes', (_ev, malId: number, ep: number, duration?: number) => fetchSkipTimes(malId, ep, duration))

  ipcMain.handle('stream:player', (_ev, wcId: number, cmd: PlayerCommand) => playerCommand(Number(wcId), cmd))
  // Only the show name, episode number and the webview's box in our window come from the renderer — never a path.
  ipcMain.handle('stream:screenshot', (_ev, wcId: number, meta: { show?: unknown; ep?: unknown; view?: Box }) =>
    takeScreenshot(Number(wcId), meta ?? {}, path.join(app.getPath('pictures'), 'Home Media')))

  // Settings
  ipcMain.handle('sources:snapshot', () => e.snapshot())
  ipcMain.handle('sources:refreshManifest', () => e.refreshManifest(true))
  ipcMain.handle('sources:discover', async (_ev, providerId?: string) => {
    const ids = providerId ? [providerId] : e.providers().map(p => p.id)
    const found = (await Promise.all(ids.map(id => e.discover(id)))).flat()
    return { found }
  })
  ipcMain.handle('sources:recheck', async (_ev, origin?: string) => {
    const origins = origin ? [origin] : Object.keys(e.state.domains).filter(o => !e.state.domains[o].removed)
    await Promise.all(origins.map(o => e.ensureSafety(o, true)))
    await e.healthTick()
  })
  ipcMain.handle('sources:approve', (_ev, origin: string, approved: boolean) => e.approveDomain(origin, approved))
  ipcMain.handle('sources:removeDomain', (_ev, origin: string) => e.removeDomain(origin))
  ipcMain.handle('sources:addDomain', (_ev, providerId: string, url: string) => e.addUserDomain(providerId, url))
  ipcMain.handle('sources:addProvider', (_ev, input) => e.addCustomProvider(input))
  ipcMain.handle('sources:addSiteByLink', (_ev, url: string) => e.addSiteByLink(String(url)))
  ipcMain.handle('sources:testSearch', (_ev, id: string, title: string) => e.testSearch(String(id), String(title)))
  ipcMain.handle('stream:episodeCount', (_ev, title: string, audio: 'sub' | 'dub', opts?: { titleEn?: string; anilistId?: number }) =>
    e.episodeCount(String(title), audio === 'dub' ? 'dub' : 'sub', opts ?? {}))
  ipcMain.handle('stream:useLink', (_ev, title: string, url: string, ep: number, opts?: { titleEn?: string; anilistId?: number; audio?: 'sub' | 'dub' }) =>
    e.useLink(String(title), String(url), Number(ep), opts ?? {}))
  ipcMain.handle('sources:removeProvider', (_ev, id: string) => e.removeCustomProvider(id))
  ipcMain.handle('sources:setProvider', (_ev, id: string, pref: { enabled?: boolean }) => e.setProviderPref(id, pref))
  ipcMain.handle('sources:moveProvider', (_ev, id: string, dir: -1 | 1) => e.moveProvider(id, dir))
  ipcMain.handle('sources:setOptions', (_ev, opts) => e.setOptions(opts))
}

export function flushStreamState() { engine?.flush() }

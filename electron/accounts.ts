// AniList + MyAnimeList sync: log in once, then every library change is pushed (status, progress, score,
// start/finish dates, rewatches). Changes made on the sites are pulled on request, with a preview (pull() below;
// the merge rules are in sync-merge.ts). Tokens are encrypted with safeStorage.
import { BrowserWindow, ipcMain, net, safeStorage, session, shell } from 'electron'
import crypto from 'node:crypto'
import { applySync, findAnimeIds, getAllEntryAnimeIds, getAnimeRow, getAppState, getEntryRow, getSyncEntries, onEntryChanged, setAppState } from './database'
import { MAL_STATUS, fuzzy, isRewatching, mergePlan, normalise, placeAddition, summarise, toAniListStatus, toLocalTime, type Service } from './sync-merge'

interface Account { clientId: string; token?: string; refresh?: string; expiresAt?: number; user?: string; lastSync?: number; lastError?: string }
interface AccountsState { anilist?: Account; mal?: Account }

const KEY = 'accounts'
const MAL_REDIRECT = 'http://localhost:52713/senpai-mal-callback'
const ANILIST_REDIRECT = 'https://anilist.co/api/v2/oauth/pin'

// ---- persistence (tokens encrypted at rest) ----
export function enc(v?: string) { if (!v) return v; try { return safeStorage.isEncryptionAvailable() ? 'enc:' + safeStorage.encryptString(v).toString('base64') : v } catch { return v } }
export function dec(v?: string) { if (!v?.startsWith('enc:')) return v; try { return safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')) } catch { return undefined } }
function load(): AccountsState {
  try {
    const s = JSON.parse(getAppState(KEY) ?? '{}') as AccountsState
    for (const k of ['anilist', 'mal'] as const) if (s[k]) { s[k]!.token = dec(s[k]!.token); s[k]!.refresh = dec(s[k]!.refresh) }
    return s
  } catch { return {} }
}
function save(s: AccountsState) {
  const out: AccountsState = JSON.parse(JSON.stringify(s))
  for (const k of ['anilist', 'mal'] as const) if (out[k]) { out[k]!.token = enc(out[k]!.token); out[k]!.refresh = enc(out[k]!.refresh) }
  setAppState(KEY, JSON.stringify(out))
}

// ---- OAuth in a separate, node-less window; the redirect is intercepted, never loaded ----
function authWindow(url: string, isRedirect: (u: string) => boolean): Promise<string | null> {
  return new Promise(resolve => {
    const win = new BrowserWindow({ width: 520, height: 720, autoHideMenuBar: true, title: 'Sign in',
      webPreferences: { partition: 'persist:auth', nodeIntegration: false, contextIsolation: true, sandbox: true } })
    let done = false
    const finish = (u: string | null) => { if (done) return; done = true; resolve(u); if (!win.isDestroyed()) win.close() }
    const check = (e: Electron.Event, u: string) => { if (isRedirect(u)) { e.preventDefault(); finish(u) } }
    win.webContents.on('will-redirect', check)
    win.webContents.on('will-navigate', check)
    win.webContents.on('did-navigate', (_e, u) => { if (isRedirect(u)) finish(u) })
    win.webContents.on('did-navigate-in-page', (_e, u) => { if (isRedirect(u)) finish(u) })
    win.webContents.setWindowOpenHandler(({ url: u }) => { shell.openExternal(u).catch(() => {}); return { action: 'deny' } })
    win.on('closed', () => finish(null))
    win.loadURL(url)
  })
}

const signInAgain = (site: string) => `${site} sign-in has expired — disconnect and connect again`
/** Every request gives up after 30 s, so a stalled connection cannot hold the sync lock until restart. */
const timeout = () => AbortSignal.timeout(30_000)

async function gqlAniList(token: string, query: string, variables: Record<string, unknown> = {}) {
  const r = await net.fetch('https://graphql.anilist.co', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query, variables }), signal: timeout(),
  })
  const j = await r.json().catch(() => ({}))
  if (r.status === 401 || j.errors?.[0]?.status === 401) throw new Error(signInAgain('AniList'))
  if (r.status === 429) throw new Error('AniList is rate-limiting requests — wait a minute and try again')
  if (!r.ok || j.errors?.length) throw new Error(j.errors?.[0]?.message ?? `AniList HTTP ${r.status}`)
  return j.data
}

async function malToken(body: Record<string, string>) {
  const r = await net.fetch('https://myanimelist.net/v1/oauth2/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString(), signal: timeout(),
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok || !j.access_token) throw new Error(j.message ?? j.error ?? `MAL HTTP ${r.status}`)
  return j as { access_token: string; refresh_token: string; expires_in: number }
}

async function login(service: Service): Promise<{ ok: boolean; message: string }> {
  const s = load()
  const acct = s[service]
  if (!acct?.clientId) return { ok: false, message: 'Enter your client ID first' }
  try {
    if (service === 'anilist') {
      const url = await authWindow(
        `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(acct.clientId)}&response_type=token`,
        u => u.startsWith(ANILIST_REDIRECT) && u.includes('access_token='))
      if (!url) return { ok: false, message: 'Sign-in cancelled' }
      const h = new URLSearchParams(url.split('#')[1] ?? '')
      acct.token = h.get('access_token') ?? undefined
      acct.expiresAt = Date.now() + Number(h.get('expires_in') ?? 31_536_000) * 1000
      const me = await gqlAniList(acct.token!, 'query { Viewer { name } }')
      acct.user = me.Viewer?.name
    } else {
      const verifier = crypto.randomBytes(48).toString('base64url') // MAL supports only the "plain" PKCE method
      const state = crypto.randomBytes(12).toString('hex')
      const url = await authWindow(
        `https://myanimelist.net/v1/oauth2/authorize?response_type=code&client_id=${encodeURIComponent(acct.clientId)}` +
        `&code_challenge=${verifier}&code_challenge_method=plain&state=${state}&redirect_uri=${encodeURIComponent(MAL_REDIRECT)}`,
        u => u.startsWith(MAL_REDIRECT))
      if (!url) return { ok: false, message: 'Sign-in cancelled' }
      const q = new URL(url).searchParams
      if (q.get('state') !== state || !q.get('code')) return { ok: false, message: 'Sign-in failed (state mismatch)' }
      const t = await malToken({ client_id: acct.clientId, grant_type: 'authorization_code', code: q.get('code')!, redirect_uri: MAL_REDIRECT, code_verifier: verifier })
      acct.token = t.access_token; acct.refresh = t.refresh_token; acct.expiresAt = Date.now() + t.expires_in * 1000
      const res = await net.fetch('https://api.myanimelist.net/v2/users/@me', { headers: { Authorization: `Bearer ${acct.token}` }, signal: timeout() })
      if (!res.ok) throw new Error(`MyAnimeList did not accept the sign-in (HTTP ${res.status})`)
      acct.user = (await res.json())?.name
    }
    acct.lastError = undefined
    const now = load() // the sign-in window was open for a while: write onto the state as it is now
    now[service] = acct
    save(now)
    return { ok: true, message: `Connected as ${acct.user ?? 'you'}` }
  } catch (e: any) {
    return { ok: false, message: `Sign-in failed: ${e?.message ?? e}` }
  }
}

// Account state is always read fresh and written back straight away, never carried across a network wait: a push that
// started before a token refresh must not save its old copy of the tokens over the new ones.
let refreshing: Promise<string> | null = null
async function malAccessToken(): Promise<string | null> {
  const a = load().mal
  if (!a?.token) return null
  if (a.expiresAt && Date.now() < a.expiresAt - 60_000) return a.token
  if (!a.refresh) return null
  // One refresh at a time (the refresh token is replaced when used); everyone waiting gets the same new token.
  return refreshing ??= malToken({ client_id: a.clientId, grant_type: 'refresh_token', refresh_token: a.refresh }).then(t => {
    const s = load(), m = s.mal
    if (m && m.refresh === a.refresh) { // not disconnected / reconnected in the meantime
      m.token = t.access_token; m.refresh = t.refresh_token; m.expiresAt = Date.now() + t.expires_in * 1000
      save(s)
    }
    return t.access_token
  }).finally(() => { refreshing = null })
}

/**
 * Push one library entry to every connected service. A value that is unset here (score, rewatches) is left alone on the site.
 * Returns false when a service refused or could not be reached (the reason is kept as that account's last error).
 */
async function push(animeId: number): Promise<boolean> {
  const s = load() // read-only copy: which services are connected
  const anime = getAnimeRow(animeId), entry = getEntryRow(animeId)
  if (!anime || !entry) return true
  if ((anime.media_type ?? 'anime') !== 'anime') return true // movies and TV shows are never sent to AniList / MAL
  const errors: string[] = []
  const outcome: Partial<Record<Service, string | null>> = {} // null = sent, text = why not
  if (s.anilist?.token && anime.anilist_id) {
    try {
      // scoreRaw is always out of 100; plain `score` is read in the account's own scale (8 would mean 8/100 on a 100-point account).
      await gqlAniList(s.anilist.token, `mutation ($id: Int, $status: MediaListStatus, $progress: Int, $score: Int, $s: FuzzyDateInput, $c: FuzzyDateInput, $r: Int) {
        SaveMediaListEntry(mediaId: $id, status: $status, progress: $progress, scoreRaw: $score, startedAt: $s, completedAt: $c, repeat: $r) { id } }`, {
        id: anime.anilist_id, status: toAniListStatus(entry),
        progress: entry.progress ?? 0, score: entry.my_score ? entry.my_score * 10 : undefined, s: fuzzy(entry.started_at), c: fuzzy(entry.finished_at), r: entry.rewatch_count || undefined,
      })
      outcome.anilist = null
    } catch (e: any) { errors.push(`AniList: ${e?.message ?? e}`); outcome.anilist = String(e?.message ?? e) }
  }
  if (s.mal?.token && anime.mal_id) {
    try {
      const token = await malAccessToken()
      if (!token) throw new Error(signInAgain('MyAnimeList'))
      {
        const body = new URLSearchParams({ status: MAL_STATUS[entry.my_status] ?? 'plan_to_watch', num_watched_episodes: String(entry.progress ?? 0), is_rewatching: String(isRewatching(entry)) })
        if (entry.my_score) body.set('score', String(entry.my_score))
        if (entry.rewatch_count) body.set('num_times_rewatched', String(entry.rewatch_count))
        if (entry.started_at) body.set('start_date', entry.started_at)
        if (entry.finished_at) body.set('finish_date', entry.finished_at)
        const r = await net.fetch(`https://api.myanimelist.net/v2/anime/${anime.mal_id}/my_list_status`, {
          method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), signal: timeout(),
        })
        if (r.status === 401) throw new Error(signInAgain('MyAnimeList'))
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        outcome.mal = null
      }
    } catch (e: any) { errors.push(`MAL: ${e?.message ?? e}`); outcome.mal = String(e?.message ?? e) }
  }
  // Only "last sync" / "last error" are written, onto the state as it is now (still-connected accounts only).
  const now = load()
  for (const k of ['anilist', 'mal'] as const) {
    const a = now[k], o = outcome[k]
    if (!a?.token || o === undefined) continue
    if (o === null) { a.lastSync = Date.now(); a.lastError = undefined } else a.lastError = o
  }
  save(now)
  return !errors.length
}

// Debounce per show: several quick edits (progress + status + date) → one push.
const pending = new Map<number, ReturnType<typeof setTimeout>>()
function schedule(animeId: number) {
  const s = load()
  if (!s.anilist?.token && !s.mal?.token) return
  clearTimeout(pending.get(animeId))
  pending.set(animeId, setTimeout(() => { pending.delete(animeId); push(animeId).catch(() => {}) }, 4000))
}
/** Quitting: the pushes still waiting for their debounce are sent now, waited for at most `ms` (best effort). */
export async function flushPendingPushes(ms: number): Promise<void> {
  const ids = [...pending.keys()]
  for (const id of ids) clearTimeout(pending.get(id))
  pending.clear()
  if (ids.length) await Promise.race([Promise.allSettled(ids.map(id => push(id))), sleep(ms)])
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

/** The signed-in user's whole anime list, raw (every entry is validated by normalise() before use). */
async function fetchRemote(service: Service): Promise<{ raws: unknown[]; notes: string[] }> {
  const s = load()
  if (service === 'anilist') {
    const a = s.anilist
    if (!a?.token) throw new Error('AniList is not connected')
    if (a.expiresAt && Date.now() > a.expiresAt) throw new Error(signInAgain('AniList'))
    const id = (await gqlAniList(a.token, 'query { Viewer { id } }'))?.Viewer?.id
    if (!Number.isInteger(id)) throw new Error('AniList did not say whose list this is')
    // One request for the whole list (AniList only splits it up when asked to with chunk / perChunk).
    const c = (await gqlAniList(a.token, `query ($id: Int) { MediaListCollection(userId: $id, type: ANIME) { hasNextChunk lists { entries {
      mediaId status progress score(format: POINT_10) repeat startedAt { year month day } completedAt { year month day } updatedAt
      media { idMal title { romaji english } } } } } }`, { id }))?.MediaListCollection
    if (!Array.isArray(c?.lists)) throw new Error('AniList sent an answer Home Media does not understand')
    // A show in a custom list is in its status list too; mergePlan() keeps one copy.
    return { raws: c.lists.flatMap((l: any) => Array.isArray(l?.entries) ? l.entries : []), notes: c.hasNextChunk ? ['AniList sent only part of the list — the rest was not compared'] : [] }
  }
  if (!s.mal?.token) throw new Error('MyAnimeList is not connected')
  let token: string | null
  try { token = await malAccessToken() } catch (e: any) { throw new Error(`MyAnimeList sign-in could not be renewed (${e?.message ?? e}) — if this keeps happening, disconnect and connect again`) }
  if (!token) throw new Error(signInAgain('MyAnimeList'))
  const API = 'https://api.myanimelist.net/v2/users/'
  let url: string | null = `${API}@me/animelist?${new URLSearchParams({ fields: 'list_status{status,score,num_episodes_watched,is_rewatching,num_times_rewatched,start_date,finish_date,updated_at}', limit: '1000', nsfw: 'true' })}`
  const raws: unknown[] = []
  // ponytail: 20 pages × 1000 shows, one request at a time; a longer list is cut off with a note.
  for (let page = 0; url && page < 20; page++) {
    if (page) await sleep(500)
    const r = await net.fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: timeout() })
    if (r.status === 401) throw new Error(signInAgain('MyAnimeList'))
    if (!r.ok) throw new Error(`MyAnimeList HTTP ${r.status}`)
    const j: any = await r.json().catch(() => null)
    if (!Array.isArray(j?.data)) throw new Error('MyAnimeList sent an answer Home Media does not understand')
    raws.push(...j.data)
    const next: unknown = j.paging?.next
    if (next != null && (typeof next !== 'string' || !next.startsWith(API))) throw new Error('MyAnimeList sent an unexpected next-page link')
    url = next ?? null // the token is only ever sent to api.myanimelist.net
  }
  return { raws, notes: url ? ['MyAnimeList list is longer than 20 000 shows — the rest was not compared'] : [] }
}

export function registerAccountHandlers(backupDb: () => void) {
  onEntryChanged(schedule)
  const status = () => {
    const s = load()
    const view = (a?: Account) => a ? { clientId: a.clientId, connected: !!a.token, user: a.user ?? null, lastSync: a.lastSync ?? null, lastError: a.lastError ?? null, expiresAt: a.expiresAt ?? null } : null
    return { anilist: view(s.anilist), mal: view(s.mal), anilistRedirect: ANILIST_REDIRECT, malRedirect: MAL_REDIRECT }
  }
  ipcMain.handle('accounts:status', status)
  ipcMain.handle('accounts:setClientId', (_e, service: Service, clientId: string) => {
    const s = load()
    const id = String(clientId ?? '').trim().slice(0, 200)
    s[service] = { ...(s[service] ?? { clientId: '' }), clientId: id }
    save(s)
    return status()
  })
  ipcMain.handle('accounts:login', (_e, service: Service) => login(service === 'mal' ? 'mal' : 'anilist'))
  ipcMain.handle('accounts:logout', async (_e, service: Service) => {
    const s = load()
    if (s[service]) s[service] = { clientId: s[service]!.clientId }
    save(s)
    // The sign-in window's cookies too: the next sign-in asks again instead of reusing the old session.
    await session.fromPartition('persist:auth').clearStorageData().catch(() => {})
    return status()
  })
  // One whole-library sync at a time: a second request (palette + Settings, or a double click) joins the one already running
  // instead of doubling the request rate.
  let syncing: Promise<{ pushed: number } & ReturnType<typeof status>> | null = null
  let pulling = false
  const BUSY = 'Another sync is still running — try again when it has finished'
  ipcMain.handle('accounts:syncAll', () => pulling ? { pushed: 0, message: BUSY, ...status() } : syncing ??= (async () => {
    const ids = getAllEntryAnimeIds()
    let done = 0
    for (const id of ids) { if (await push(id).catch(() => false)) done++; await sleep(800) } // ~75/min, under AniList's limit
    return { pushed: done, ...status() }
  })().finally(() => { syncing = null }))

  // Pull: compare the site's list with the library. Preview changes nothing; apply fetches and compares again, so it
  // acts on the site's list as it is at that moment (it can differ from the preview if something changed in between).
  // ponytail: manual pull with preview; add scheduled pull once proven on a real account.
  const pull = async (service: unknown, apply: boolean) => {
    if (service !== 'anilist' && service !== 'mal') return { ok: false as const, message: 'Unknown service' }
    if (pulling || syncing) return { ok: false as const, message: BUSY }
    pulling = true
    let sendingInBackground = false
    try {
      const site = service === 'anilist' ? 'AniList' : 'MyAnimeList'
      const { raws, notes } = await fetchRemote(service)
      const { entries, rejected } = normalise(service, raws)
      const plan = mergePlan(service, getSyncEntries(), entries)
      if (rejected) plan.notes.unshift(`${rejected} ${rejected === 1 ? 'entry' : 'entries'} from ${site} had values Home Media does not understand and ${rejected === 1 ? 'was' : 'were'} ignored`)
      plan.notes.unshift(...notes)
      // A site-only show whose two ids belong to two different shows here cannot be placed safely: not added, and said so
      // (in the preview and after applying alike).
      plan.newLocal = plan.newLocal.filter(r => {
        const o = findAnimeIds(r.malId, r.anilistId)
        if (placeAddition(o.byMal, o.byAniList).action !== 'reject') return true
        plan.notes.push(`${r.title}: its AniList and MyAnimeList ids point at two different shows in Home Media — not added`)
        return false
      })
      const summary = summarise(plan)
      if (!apply) return { ok: true as const, ...summary }

      let applied: ReturnType<typeof applySync> = { updated: 0, added: 0, linked: 0, failed: 0, failedUpdates: [] }
      if (plan.toApplyLocally.length || plan.newLocal.length || plan.toLink.length) {
        try { backupDb() } catch (e: any) { throw new Error(`Could not back up the library first, so nothing was changed (${e?.message ?? e})`) }
        applied = applySync(plan.toApplyLocally, plan.newLocal.map(r => ({
          anilist_id: r.anilistId, mal_id: r.malId, title: r.title, stamp: r.updatedAt ? toLocalTime(r.updatedAt) : null,
          entry: { my_status: r.status, progress: r.progress, my_score: r.score || null, started_at: r.started_at, finished_at: r.finished_at, rewatch_count: r.rewatch, source: service },
        })), plan.toLink)
      }
      const s = load()
      if (s[service]) { s[service]!.lastSync = Date.now(); s[service]!.lastError = undefined; save(s) }

      // Sending takes about a second per show: it runs after this call has returned (so the window is showing the pulled
      // values before anything else can be edited on top of old ones), still under the sync lock; 'accounts:pushDone' reports it.
      // A show whose merged values could not be written here is not sent: that would push the un-merged row.
      const notWritten = new Set(applied.failedUpdates)
      const ids = plan.toPush.map(p => p.anime_id).filter(id => !notWritten.has(id))
      if (ids.length) {
        sendingInBackground = true
        void (async () => {
          let sent = 0, failed = 0
          try {
            for (const id of ids) { if (await push(id).catch(() => false)) sent++; else failed++; await sleep(800) }
          } finally {
            pulling = false
            for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('accounts:pushDone', { service, sent, failed })
          }
        })()
      }
      return { ok: true as const, ...summary, applied, sending: ids.length, status: status() }
    } catch (e: any) {
      return { ok: false as const, message: String(e?.message ?? e) }
    } finally { if (!sendingInBackground) pulling = false }
  }
  ipcMain.handle('accounts:pullPreview', (_e, service: unknown) => pull(service, false))
  ipcMain.handle('accounts:pullApply', (_e, service: unknown) => pull(service, true))
}

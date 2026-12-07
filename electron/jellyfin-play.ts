// Playing the user's own files from their Jellyfin server: find the item a library row is, ask Jellyfin how it can be
// played, and keep Jellyfin's own resume / played state in step. Built from Jellyfin's server source (10.10), no
// server was available to try it against.
//
// The renderer never gets the API key: stream addresses are handed over without it and the main process adds the
// Authorization header to the app window's own media requests (streamAuth, wired in main.ts). Subtitles are fetched
// here and handed over as text. Nothing here runs until Jellyfin has been set up in Settings.
//
// An API key belongs to no Jellyfin user, so the user is chosen in Settings ("Watch as") and sent with every request.
// For the same reason Jellyfin's playback reports (Sessions/Playing…) run in a session without a user and do not move
// anyone's resume position: the position is written with UserItems/{id}/UserData as well.
import { getServerRows } from './database'
import { KEY_OK, ServerError, checkAddress, deviceId, jellyfinAuth, loadConfig, patchService, publicConfig, tvdbFor, type ServerConfig, type ServerContext } from './home-server'
import { flattenSeasons, loadSeasons, seasonEpisodeOf } from './tmdb'

const text = (v: unknown, max: number): string | null => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
const int = (v: unknown, min: number, max: number): number | null => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : null
const list = (v: unknown, max: number): any[] => Array.isArray(v) ? v.slice(0, max) : []
/** A Jellyfin id as it may go into a request path: a GUID, with or without dashes. */
export const guid = (v: unknown): string | null => typeof v === 'string' && /^[0-9a-f]{32}$|^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : null
/** Media source / play session ids: usually GUIDs too, but only promised to be strings. */
const token = (v: unknown): string | null => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null
const TICKS = 10_000_000 // Jellyfin counts time in 100 ns ticks
const MAX_SECONDS = 1_000_000
const secs = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v / TICKS, MAX_SECONDS) : 0
const seconds = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_SECONDS ? v : null

// ---------------------------------------------------------------- mapping (server json → checked values)

export interface JfItem { id: string; name: string; /** Seconds. */ position: number; played: boolean; /** Seconds; 0 = not told. */ runtime: number; /** Movies: other items with the same TMDB id (another version of the file). */ alt?: JfItem[] }
export interface JfEpisode extends JfItem { season: number; episode: number; /** Last episode number of a file that holds several. */ end: number }
export interface JfLibrary { movies: Map<number, JfItem>; tvdb: Map<number, JfItem>; tmdb: Map<number, JfItem> }

export function mapItem(raw: any): JfItem | null {
  const id = guid(raw?.Id), name = text(raw?.Name, 300)
  return id && name ? { id, name, position: secs(raw.UserData?.PlaybackPositionTicks), played: raw.UserData?.Played === true, runtime: secs(raw.RunTimeTicks) } : null
}

/** GET /Users → the users to choose from (disabled ones left out). */
export function mapUsers(raw: unknown): { id: string; name: string }[] {
  return list(raw, 200).flatMap(u => { const id = guid(u?.Id), name = text(u?.Name, 100); return id && name && u.Policy?.IsDisabled !== true ? [{ id, name }] : [] })
}

/** A provider id ("Tmdb": "550"): the name in any case, the value a plain positive number. */
function providerId(ids: unknown, name: string): number | null {
  if (!ids || typeof ids !== 'object') return null
  for (const [k, v] of Object.entries(ids).slice(0, 30)) {
    if (k.toLowerCase() !== name || typeof v !== 'string' || !/^[1-9]\d{0,9}$/.test(v)) continue
    return Number(v) <= 2_000_000_000 ? Number(v) : null
  }
  return null
}

/**
 * GET /Items (movies and series with their ProviderIds) → lookups by TMDB / TVDB id.
 * Jellyfin 10.10 has no query parameter for "the item with this provider id", so the list is read once and matched here.
 * Two items with the same id: the first one listed is used; for a movie the others are kept as alternatives (`alt`),
 * tried when the first cannot be played as it is.
 */
export function mapLibrary(raw: any): JfLibrary {
  const lib: JfLibrary = { movies: new Map(), tvdb: new Map(), tmdb: new Map() }
  const put = (map: Map<number, JfItem>, id: number | null, item: JfItem) => { if (id && !map.has(id)) map.set(id, item) }
  for (const r of list(raw?.Items, 200_000)) {
    const item = mapItem(r)
    if (!item) continue
    if (r.Type === 'Movie') {
      const tmdb = providerId(r.ProviderIds, 'tmdb'), first = tmdb ? lib.movies.get(tmdb) : undefined
      if (first) (first.alt ??= []).push(item); else put(lib.movies, tmdb, item)
    }
    else if (r.Type === 'Series') { put(lib.tvdb, providerId(r.ProviderIds, 'tvdb'), item); put(lib.tmdb, providerId(r.ProviderIds, 'tmdb'), item) }
  }
  return lib
}

/** GET /Shows/{id}/Episodes → the episodes that have a file. */
export function mapJfEpisodes(raw: any): JfEpisode[] {
  return list(raw?.Items, 20_000).flatMap((r): JfEpisode[] => {
    const item = mapItem(r), season = int(r?.ParentIndexNumber, 0, 10_000), episode = int(r?.IndexNumber, 0, 100_000)
    if (!item || season === null || episode === null || r.LocationType === 'Virtual') return []
    return [{ ...item, season, episode, end: Math.max(episode, int(r.IndexNumberEnd, 0, 100_000) ?? episode) }]
  })
}
/** The file for SxxEyy (a file that holds E01-E02 answers for both). */
export const findEpisode = (eps: JfEpisode[], season: number, episode: number): JfEpisode | null =>
  eps.find(e => e.season === season && episode >= e.episode && episode <= e.end) ?? null

// ---------------------------------------------------------------- what the player can take

const H264_8BIT = [
  { Condition: 'EqualsAny', Property: 'VideoProfile', Value: 'high|main|baseline|constrained baseline|constrained high', IsRequired: false },
  { Condition: 'LessThanEqual', Property: 'VideoBitDepth', Value: '8', IsRequired: false },
]
/**
 * What a plain <video> in Electron (Chromium) plays as it is; everything else Jellyfin is asked to convert into ONE
 * http stream of fragmented MP4 (h264 + aac), which <video> plays without an HLS library.
 * Assumed, not tried on a real file: mkv with h264 / aac plays in Chromium (it does in Chrome); 10-bit h264 does not
 * (kept out by the codec profile); HEVC, AC3 / E-AC3 / DTS audio are converted.
 * ponytail: the transcode is always stereo aac at the server's default quality; add bitrate / channel choices if asked.
 */
export const DEVICE_PROFILE = {
  Name: 'Senpai', MaxStreamingBitrate: 120_000_000, MaxStaticBitrate: 120_000_000,
  DirectPlayProfiles: [
    { Type: 'Video', Container: 'mp4,m4v,mov,mkv', VideoCodec: 'h264,vp9,av1', AudioCodec: 'aac,mp3,opus,flac' },
    { Type: 'Video', Container: 'webm', VideoCodec: 'vp8,vp9,av1', AudioCodec: 'opus,vorbis' },
  ],
  TranscodingProfiles: [{ Type: 'Video', Container: 'mp4', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'http', Context: 'Streaming', MaxAudioChannels: '2' }],
  ContainerProfiles: [],
  CodecProfiles: [{ Type: 'Video', Codec: 'h264', Conditions: H264_8BIT }],
  SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
}

/** The only Jellyfin paths the player loads: /Videos/{id}/stream[.ext] under the saved address. */
const streamPath = (base: URL, u: URL): boolean =>
  new RegExp(`^${base.pathname.replace(/\/+$/, '').replace(/[.]/g, '\\.')}/videos/[0-9a-f-]{32,36}/stream(\\.[a-z0-9]{1,10})?$`, 'i').test(u.pathname)

/**
 * One MediaSource of a PlaybackInfo answer → the address to play, WITHOUT any key in it.
 * direct: the file as it is (stream?static=true). transcode: Jellyfin's TranscodingUrl, which also covers a remux;
 * it carries `api_key=<the key>`, which is removed here. Anything else (an HLS playlist, a path that is not a video
 * stream) → null: this player cannot take it.
 */
export function chooseStream(base: string, itemId: string, source: any, device = deviceId()): { mode: 'direct' | 'transcode'; url: string } | null {
  const id = guid(itemId), sourceId = token(source?.Id)
  let home: URL
  try { home = new URL(base) } catch { return null }
  if (!id || !sourceId) return null
  if (source.SupportsDirectPlay === true) {
    const ext = /^[a-z0-9]{1,10}$/.exec(String(source.Container ?? '').split(',')[0].toLowerCase())?.[0] // "mov,mp4,m4a" → mov
    const u = new URL(`${base}/Videos/${id}/stream${ext ? `.${ext}` : ''}`)
    u.searchParams.set('static', 'true'); u.searchParams.set('mediaSourceId', sourceId); u.searchParams.set('deviceId', device)
    const tag = token(source.ETag)
    if (tag) u.searchParams.set('Tag', tag)
    return { mode: 'direct', url: u.toString() }
  }
  const t = source.SupportsTranscoding !== false && typeof source.TranscodingUrl === 'string' && source.TranscodingUrl.length <= 4000 ? source.TranscodingUrl : null
  if (!t || !t.startsWith('/') || String(source.TranscodingSubProtocol ?? 'http').toLowerCase() !== 'http') return null
  let u: URL
  try { u = new URL(base + t) } catch { return null }
  if (u.origin !== home.origin || u.username || u.password || !streamPath(home, u)) return null
  for (const k of [...u.searchParams.keys()]) if (/^(api_?key|token|x-(emby|mediabrowser)-token)$/i.test(k)) u.searchParams.delete(k)
  u.hash = ''
  return { mode: 'transcode', url: u.toString() }
}

/**
 * The Authorization header for a media request of the app window, or null. Only for GET / HEAD of a video stream on
 * EXACTLY the saved Jellyfin address (scheme, host and port; no user name in the URL) — a look-alike host, another
 * port, another path on the server (its API) or another method gets nothing.
 */
export function streamAuth(url: string, method: string, cfg: ServerConfig, device?: string): string | null {
  const c = cfg.jellyfin
  if (!c?.url || !c.key || !KEY_OK.test(c.key) || (method !== 'GET' && method !== 'HEAD')) return null
  const address = checkAddress(c.url, c.outside === true)
  if (!address.ok) return null
  try {
    const u = new URL(url), home = new URL(address.url)
    return u.origin === home.origin && !u.username && !u.password && streamPath(home, u) ? jellyfinAuth(c.key, device) : null
  } catch { return null }
}

/** The user to watch as: the saved one if the server lists it, else the only user there is, else none. */
export function pickUser(all: { id: string }[], savedIn: unknown): string | null {
  const saved = guid(savedIn)
  return saved && all.some(u => u.id === saved) ? saved : all.length === 1 ? all[0].id : null
}

/**
 * What main.ts answers to the app session's onBeforeSendHeaders: the request headers to send, or null to leave the
 * request as it is. Only a media request (a <video>) made by the main window is ever touched — not a webview's, not a
 * fetch / xhr, not a frame, not with the window gone. One that is a video stream on the saved Jellyfin address gets
 * the Authorization header; any other gets an Authorization header REMOVED, so a header set for one hop is never
 * carried to wherever a redirect points. Nothing saved for Jellyfin: answered at once, nothing touched.
 */
export function streamHeaders(d: { url: string; method: string; resourceType: string; webContentsId?: number; requestHeaders: Record<string, string> }, windowId: number | null | undefined, config: () => ServerConfig, device?: string): Record<string, string> | null {
  if (d.resourceType !== 'media' || typeof windowId !== 'number' || d.webContentsId !== windowId) return null
  const cfg = config()
  if (!cfg.jellyfin) return null
  const auth = streamAuth(d.url, d.method, cfg, device)
  const sent = Object.keys(d.requestHeaders).filter(k => k.toLowerCase() === 'authorization')
  if (!auth && !sent.length) return null
  const headers = Object.fromEntries(Object.entries(d.requestHeaders).filter(([k]) => !sent.includes(k)))
  return auth ? { ...headers, Authorization: auth } : headers
}

export interface Track { index: number; label: string; default: boolean }
/**
 * The subtitle and audio tracks of a MediaSource. Only text subtitles can be shown (fetched as WebVTT); picture
 * subtitles (PGS, VobSub) would have to be burned into the video by the server, which this player does not ask for.
 */
export function mapTracks(source: any): { subtitles: Track[]; imageSubs: number; audio: Track[] } {
  const subtitles: Track[] = [], audio: Track[] = []
  let imageSubs = 0
  for (const s of list(source?.MediaStreams, 200)) {
    const index = int(s?.Index, 0, 1000)
    if (index === null || (s.Type !== 'Subtitle' && s.Type !== 'Audio')) continue
    const track = { index, label: text(s.DisplayTitle, 100) ?? text(s.Language, 40) ?? `Track ${index}`, default: s.IsDefault === true }
    if (s.Type === 'Audio') audio.push(track)
    else if (s.IsTextSubtitleStream === true) subtitles.push(track)
    else imageSubs++
  }
  return { subtitles, imageSubs, audio }
}

/**
 * Where playback starts, in seconds: Senpai's own saved position for the episode when it has one, else Jellyfin's.
 * A position in the first 30 s or the last minute is not resumed (the rule of src/lib/resume.ts), and neither is a
 * Jellyfin position past the point where the episode counts as watched: starting there would mark it watched at once.
 */
export const WATCHED_AT = 0.85 // the same number as WATCHED_AT in src/lib/player.ts (main cannot import from src/; the tests compare them)
export function resumeChoice(app: { t?: unknown; d?: unknown } | null | undefined, jellyfin: number, duration: number): number {
  const ok = (t: unknown, d: number): t is number => typeof t === 'number' && Number.isFinite(t) && t > 30 && t <= MAX_SECONDS && (!d || t < d - 60)
  if (app && ok(app.t, duration || (seconds(app.d) ?? 0))) return Math.floor(app.t)
  return ok(jellyfin, duration) && !(duration && jellyfin / duration > WATCHED_AT) ? Math.floor(jellyfin) : 0
}

export interface PlayReport { itemId: string; sourceId: string; playSessionId: string | null; position: number; paused: boolean; mode: 'direct' | 'transcode' }
/** A renderer's report, checked: ids that are safe in a path, a sane position. */
export function checkReport(r: any): PlayReport | null {
  const itemId = guid(r?.itemId), sourceId = token(r?.sourceId), position = seconds(r?.position)
  if (!itemId || !sourceId || position === null) return null
  return { itemId, sourceId, playSessionId: token(r.playSessionId), position, paused: r.paused === true, mode: r.mode === 'transcode' ? 'transcode' : 'direct' }
}
/** The body of Sessions/Playing, /Progress and /Stopped (PlaybackStartInfo / PlaybackProgressInfo / PlaybackStopInfo share these fields). */
export const reportBody = (r: PlayReport) => ({
  ItemId: r.itemId, MediaSourceId: r.sourceId, ...(r.playSessionId ? { PlaySessionId: r.playSessionId } : {}),
  PositionTicks: Math.round(r.position * TICKS), IsPaused: r.paused, CanSeek: true, PlayMethod: r.mode === 'direct' ? 'DirectPlay' : 'Transcode',
})

/** The item's page in Jellyfin's own web player. Assumed route (jellyfin-web 10.9+): /web/#/details?id=. */
export const webUrl = (base: string, itemId: string) => `${base}/web/#/details?id=${itemId}`

// ---------------------------------------------------------------- IPC

export type PlayFailure = 'not-set' | 'no-user' | 'unmatched' | 'absent' | 'unsupported' | 'error'
const SUB_MAX = 5 * 1024 * 1024

export function registerPlayHandlers(ctx: ServerContext, deps: { handle: (channel: string, fn: (...args: any[]) => any) => void; openExternal: (url: string) => unknown }) {
  const { api, src, rowOf, fillTvdb } = ctx
  const no = (reason: PlayFailure, message: string, itemId?: string) => ({ ok: false as const, reason, message, ...(itemId ? { itemId } : {}) })
  const broken = (e: unknown) => no(e instanceof ServerError && e.reason === 'not-set' ? 'not-set' : 'error', ctx.fail(e).message)
  const address = (): string | null => { const c = loadConfig().jellyfin, a = c ? checkAddress(c.url, c.outside === true) : null; return a?.ok ? a.url : null }

  const users = () => api.cached('jellyfin:users', 60_000, async () => mapUsers(await api.jf('/Users')))
  /**
   * Who is watching: the user picked in Settings when the server still lists that user, else the only user there is,
   * else nobody (a saved user who was deleted on the server is not used). One rule for Settings and for playback.
   */
  const userOf = async (): Promise<string | null> => pickUser(await users(), loadConfig().jellyfin?.user)
  const library = (user: string) => api.cached(`jellyfin:library:${user}`, 60_000, async () =>
    mapLibrary(await api.jf('/Items', { query: { userId: user, recursive: true, includeItemTypes: 'Movie,Series', fields: 'ProviderIds', enableImages: false, enableTotalRecordCount: false } })))
  const episodes = (user: string, seriesId: string) => api.cached(`jellyfin:episodes:${user}:${seriesId}`, 30_000, async () =>
    mapJfEpisodes(await api.jf(`/Shows/${seriesId}/Episodes`, { query: { userId: user, isMissing: false, enableImages: false } })))

  /** The Jellyfin item for one episode of a row (a movie: the movie), or why there is none. Nothing is matched by title. */
  async function find(row: any, episode: number, user: string): Promise<JfItem | ReturnType<typeof no>> {
    const lib = await library(user)
    if (row.media_type === 'movie') return lib.movies.get(row.tmdb_id) ?? no('absent', 'This movie is not in your Jellyfin library')
    let series: JfItem | undefined, at: { season: number; episode: number } | null
    if (row.media_type === 'tv') {
      series = lib.tvdb.get(row.tvdb_id) ?? lib.tmdb.get(row.tmdb_id)
      if (!series && !row.tvdb_id) { const { tvdb } = await tvdbFor(row, src); series = tvdb ? lib.tvdb.get(tvdb) : undefined }
      // ponytail: by season / episode number, which TMDB and the library usually share; a show the two number differently plays the wrong file or none.
      at = seasonEpisodeOf(flattenSeasons(loadSeasons(row.tmdb_id)), episode)
      if (series && !at) return no('unmatched', 'Senpai does not know which season this episode is in yet — open the show\'s page once, then try again')
    } else {
      if (row.format === 'MOVIE') return no('unmatched', 'Anime movies are not matched with the server yet')
      const { tvdb, map, failed } = await tvdbFor(row, src)
      // Without the live mapping nothing is played, also for a row matched earlier: its saved season says which season
      // the entry is in, not where in that season its episodes start (a "Part 2" is S04E17 onwards).
      if (!tvdb || !map) return failed ? no('error', 'Could not look this anime up just now (ani.zip is not answering) — try again in a moment') : no('unmatched', 'No TheTVDB match is known for this anime, so its files cannot be found in Jellyfin')
      series = lib.tvdb.get(tvdb)
      at = map.eps.get(episode) ?? null
      // No mapping for this episode: nothing is guessed.
      if (series && !at) return no('unmatched', 'This episode has no known place in the series on TheTVDB, so its file cannot be found')
    }
    if (!series) return no('absent', 'This show is not in your Jellyfin library')
    return findEpisode(await episodes(user, series.id), at!.season, at!.episode) ?? no('absent', 'This episode is not in your Jellyfin library')
  }

  deps.handle('play:users', async () => {
    if (!loadConfig().jellyfin) return no('not-set', 'Jellyfin is not set up yet')
    try {
      const all = await users()
      return { ok: true as const, users: all, user: pickUser(all, loadConfig().jellyfin?.user) }
    } catch (e) { return broken(e) }
  })
  deps.handle('play:setUser', async (_e, id: unknown) => {
    const cfg = loadConfig(), user = guid(id)
    try {
      // Only this one field of the stored row is written (patchService): the other services are not rewritten from what could be read just now.
      if (cfg.jellyfin && user && (await users()).some(u => u.id === user)) { patchService('jellyfin', { user }); api.clear('jellyfin') }
    } catch { /* not saved: the answer shows the old choice */ }
    return publicConfig(loadConfig())
  })

  // Which of these rows can be played from Jellyfin: one remembered library list, whatever the number of rows.
  // A show counts when the series is there (whether one episode's file exists is asked when it is opened).
  // {} when Jellyfin is not set up, no user is chosen, or it does not answer: everything then behaves as without it.
  deps.handle('play:available', async (_e, ids: unknown): Promise<Record<number, true>> => {
    const out: Record<number, true> = {}
    if (!loadConfig().jellyfin || !Array.isArray(ids)) return out
    let lib: JfLibrary
    try { const user = await userOf(); if (!user) return out; lib = await library(user) } catch { return out }
    const unknown: any[] = []
    for (const row of getServerRows(ids.slice(0, 20_000).filter(id => int(id, 1, Number.MAX_SAFE_INTEGER)))) {
      if (row.media_type === 'movie') { if (lib.movies.has(row.tmdb_id)) out[row.id] = true; continue }
      if (row.media_type !== 'tv' && row.format === 'MOVIE') continue
      if (lib.tvdb.has(row.tvdb_id) || (row.media_type === 'tv' && lib.tmdb.has(row.tmdb_id))) out[row.id] = true
      else if (!row.tvdb_id && (row.media_type === 'tv' ? row.tmdb_id : row.anilist_id)) unknown.push(row) // looked up in the background, then server:changed
    }
    if (unknown.length) fillTvdb(unknown).catch(() => {})
    return out
  })

  // Everything the player needs for one episode. `seek`: start the stream there (a converted stream cannot be
  // seeked in, it is asked for again from the new position). `audio`: another audio track, which the server has to
  // put into the stream (so never the file as it is). `convert`: the file as it is did not play — ask for a converted stream.
  deps.handle('play:open', async (_e, id: unknown, episodeIn: unknown, o: any) => {
    const row = rowOf(id), episode = int(episodeIn, 1, 100_000), base = address()
    if (!row || !episode) return no('error', 'No such title')
    if (!base) return no('not-set', 'Jellyfin is not set up yet')
    try {
      const user = await userOf()
      if (!user) return no('no-user', 'Choose who to watch as in Settings → Home server → Jellyfin')
      const found = await find(row, episode, user)
      if (!('id' in found)) return found
      const audio = int(o?.audio, 0, 1000), sourceId = token(o?.sourceId)
      // A stream that is being replaced (seek, audio track, conversion) stays with the copy of the file it was.
      const copies = [found, ...(found.alt ?? []).slice(0, 4)], playing = copies.find(v => v.id === guid(o?.itemId))
      const start = seconds(o?.seek) ?? resumeChoice(o?.resume, found.position, found.runtime)
      const ask = async (item: JfItem) => {
        const info = await api.jf(`/Items/${item.id}/PlaybackInfo`, { query: { userId: user }, body: {
          UserId: user, DeviceProfile: DEVICE_PROFILE, StartTimeTicks: Math.round(start * TICKS), MaxStreamingBitrate: DEVICE_PROFILE.MaxStreamingBitrate, AutoOpenLiveStream: false,
          EnableDirectPlay: audio === null && o?.convert !== true, EnableDirectStream: true, EnableTranscoding: true,
          ...(audio !== null && sourceId ? { AudioStreamIndex: audio, MediaSourceId: sourceId } : {}),
        } })
        // Of the item's versions: the one already playing, else one that plays as it is, else the first that can be converted.
        const playable = list(info.MediaSources, 20).map(s => ({ s, stream: chooseStream(base, item.id, s) })).filter(x => x.stream)
        return { item, info, picked: playable.find(x => x.s.Id === sourceId) ?? playable.find(x => x.stream!.mode === 'direct') ?? playable[0] }
      }
      let got = await ask(playing ?? found)
      // The same movie a second time in the library: a copy that plays as it is is preferred over converting the first.
      if (!playing && audio === null && o?.convert !== true && got.picked?.stream?.mode !== 'direct') for (const other of copies.slice(1)) {
        const alt = await ask(other).catch(() => null)
        if (alt?.picked && (alt.picked.stream!.mode === 'direct' || !got.picked)) got = alt
        if (got.picked?.stream?.mode === 'direct') break
      }
      const { item, info, picked } = got
      if (!picked?.stream) return no('unsupported', "This file needs a format this player can't handle", item.id)
      const s = picked.s
      return {
        ok: true as const, itemId: item.id, name: item.name, sourceId: token(s.Id)!, playSessionId: token(info.PlaySessionId), ...picked.stream,
        start, duration: secs(s.RunTimeTicks) || item.runtime, ...mapTracks(s), audioIndex: audio ?? int(s.DefaultAudioStreamIndex, 0, 1000),
      }
    } catch (e) { return broken(e) }
  })

  // Playback reports. start / progress / stop go to Jellyfin's session (its "now playing", and stop ends a conversion);
  // the position itself is written to the user's data, since an API-key session has no user. `watched`: the episode
  // was marked as played, which reset the position — it is not written again.
  deps.handle('play:report', async (_e, kind: unknown, input: any): Promise<boolean> => {
    const r = checkReport(input), path = kind === 'start' ? '' : kind === 'progress' ? '/Progress' : kind === 'stop' ? '/Stopped' : null
    if (!r || path === null || !loadConfig().jellyfin) return false
    // Stopped: the remembered positions are out of date from now on (dropped first, so an episode opened right after does not resume from the old one).
    if (kind === 'stop') { api.clear('jellyfin', 'library'); api.clear('jellyfin', 'episodes') }
    try {
      const user = await userOf()
      const done = [api.jf(`/Sessions/Playing${path}`, { body: reportBody(r), empty: true })]
      if (user && path && input.watched !== true) done.push(api.jf(`/UserItems/${r.itemId}/UserData`, { query: { userId: user }, body: { PlaybackPositionTicks: Math.round(r.position * TICKS) }, empty: true }))
      const results = await Promise.allSettled(done)
      if (kind === 'stop') { api.clear('jellyfin', 'library'); api.clear('jellyfin', 'episodes') } // again: a list read while the position was being written
      return results.every(x => x.status === 'fulfilled')
    } catch { return false }
  })
  deps.handle('play:played', async (_e, itemIn: unknown): Promise<boolean> => {
    const itemId = guid(itemIn)
    if (!itemId || !loadConfig().jellyfin) return false
    try {
      const user = await userOf()
      if (!user) return false
      await api.jf(`/UserPlayedItems/${itemId}`, { query: { userId: user }, body: {}, empty: true })
      return true
    } catch { return false }
  })
  // One text subtitle track as WebVTT. `from`: the stream was started at that second, so the cues are moved to match.
  deps.handle('play:subtitle', async (_e, itemIn: unknown, sourceIn: unknown, indexIn: unknown, fromIn: unknown): Promise<string | null> => {
    const itemId = guid(itemIn), sourceId = token(sourceIn), index = int(indexIn, 0, 1000), from = seconds(fromIn) ?? 0
    if (!itemId || !sourceId || index === null || !loadConfig().jellyfin) return null
    try {
      const vtt = await api.jf(`/Videos/${itemId}/${sourceId}/Subtitles/${index}/Stream.vtt`, { query: from > 0 ? { startPositionTicks: Math.round(from * TICKS) } : {}, raw: true })
      return typeof vtt === 'string' && vtt.length <= SUB_MAX && /^\uFEFF?WEBVTT/.test(vtt) ? vtt : null
    } catch { return null }
  })
  // "Open in Jellyfin": the address is built here from the saved one, never taken from the renderer.
  deps.handle('play:openWeb', (_e, itemIn: unknown): boolean => {
    const itemId = guid(itemIn), base = address()
    if (!itemId || !base) return false
    const url = webUrl(base, itemId)
    if (new URL(url).origin !== new URL(base).origin) return false
    try { Promise.resolve(deps.openExternal(url)).catch(() => {}) } catch { return false }
    return true
  })
}

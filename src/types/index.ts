export type MyStatus = 'watching' | 'completed' | 'plan_to_watch' | 'on_hold' | 'dropped'
/** Movies and TV shows share the `anime` table; their metadata comes from TMDB instead of AniList. */
export type MediaType = 'anime' | 'tv' | 'movie'

export interface VideoSource {
  url: string
  quality: string
  isM3U8: boolean
}

export interface SkipTime {
  type: 'op' | 'ed' | 'recap' | 'mixed-op' | 'mixed-ed'
  startTime: number
  endTime: number
}

export interface StreamSources {
  sources: VideoSource[]
  subtitles: { url: string; lang: string }[]
  headers: Record<string, string>
  skips: SkipTime[]
}

export interface ResolveResult {
  url: string
  isSearch: boolean
  providerId?: string
  providerName?: string
  origin?: string
  tried: { providerId: string; origin?: string; reason: string }[]
  providers: { id: string; name: string; available: boolean }[]
  audio?: 'sub' | 'dub'
  audioFallback?: boolean
  audioOnPage?: boolean
}

export interface AccountView { clientId: string; connected: boolean; user: string | null; lastSync: number | null; lastError: string | null; expiresAt: number | null }
export interface AccountsStatus { anilist: AccountView | null; mal: AccountView | null; anilistRedirect: string; malRedirect: string }
/** Mirrors PlanSummary in electron/sync-merge.ts. where: 'here' = written in Home Media, 'site' = sent to the site, 'new' = show added here. */
export interface PullPreview {
  ok: true; updates: number; additions: number; pushes: number; unchanged: number
  /** Shows that get a missing AniList / MyAnimeList id recorded. */
  links: number
  /** Shows (counted in `updates`) where the site had more progress / Completed although Home Media's copy was changed later. */
  siteAhead: number
  changes: { title: string; where: 'here' | 'site' | 'new'; field: string; from: string; to: string }[]
  /** Changes beyond the listed ones. */
  more: number
  notes: string[]
}
export interface PullApplied extends PullPreview {
  /** saveError: the changes are in place but the database file could not be written yet. */
  applied: { updated: number; added: number; linked: number; failed: number; saveError?: string }
  /** Shows now being sent to the site in the background. */
  sending: number
  status: AccountsStatus
}
export interface PullError { ok: false; message: string }

/** Mirrors UpdateState in electron/updater.ts. */
export interface UpdateState {
  current: string
  latest: string | null
  available: boolean
  /** The release has an installer the app is willing to download. */
  canInstall: boolean
  /** Release notes as written. Plain text: render as text, never as HTML. */
  notes: string
  status: 'idle' | 'checking' | 'downloading' | 'ready' | 'error'
  message?: string
  progress?: { received: number; total: number }
  checkedAt?: number
}

export interface PlayerState {
  time: number
  duration: number
  paused: boolean
  rate: number
  /** Actual decoded video height (e.g. 1080). */
  height: number
  buffering: boolean
  /** Which player API controls quality, or null if the site player exposes none. */
  adapter: string | null
  /** Quality levels high → low, e.g. ['1080p', '720p', '480p']. */
  levels: string[]
  mode: 'max' | 'auto' | 'manual'
  /** Index into levels currently targeted (-1 = player auto). */
  selected: number
  playerAuto: boolean
  downgrades: number
  /** Controller messages since last poll, e.g. "Lowered to 720p (buffered 3.1s)". */
  events: string[]
  /** The on-video fullscreen button was pressed while fullscreen; the app leaves video fullscreen. */
  exitFs?: boolean
  /** You clicked / typed / scrolled inside the video frame since the last poll. */
  input?: boolean
  /** Separate subtitle tracks in the video (empty = none / burned-in). */
  subs: { tracks: string[]; current: number; on: boolean; lang: string }
  audio: 'sub' | 'dub'
  /** Requests from the in-player ⚙ menu that need the app (e.g. switch to Dub). */
  requests: ({ type: 'audio'; value: 'sub' | 'dub' } | { type: 'autoplay'; value: boolean } | { type: 'autoskip'; value: boolean })[]
}

export interface SafetyCheck { id: string; label: string; status: 'pass' | 'warn' | 'fail' | 'info'; detail: string }

export interface SourceDomain {
  origin: string
  source: 'bundled' | 'manifest' | 'discovered' | 'user'
  approved: boolean
  usable: boolean
  checking: boolean
  verdict: 'safe' | 'pending' | 'blocked' | 'unreachable' | 'unchecked'
  checks: SafetyCheck[]
  checkedAt?: number
  latencyMs?: number
  failures: number
  successes: number
  consecutiveFailures: number
  coolingDown: boolean
  cooldownUntil?: number
  lastError?: string
  lastOkAt?: number
}

export interface SourcesSnapshot {
  manifestUrl: string
  manifestVersion: number
  manifestSource: 'remote' | 'built-in'
  manifestFetchedAt?: number
  manifestError?: string
  adblock: boolean
  strictApproval: boolean
  hasSafeBrowsingKey: boolean
  discoveryLog: { at: number; providerId: string; message: string }[]
  providers: {
    id: string; name: string; enabled: boolean; priority: number; custom: boolean; layout: 'gogo' | 'generic'
    discovering: boolean; lastDiscoveryAt?: number; domains: SourceDomain[]
  }[]
}

export interface Anime {
  id: number
  mal_id: number | null
  anilist_id: number | null
  title: string
  title_en: string | null
  title_jp: string | null
  cover_url: string | null
  banner_url: string | null
  cover_accent: string | null
  episodes_total: number | null
  airing_status: string | null
  season: string | null
  season_year: number | null
  studio: string | null
  genres: string | null
  tags: string | null
  synopsis: string | null
  mean_score: number | null
  format: string | null
  source: string | null
  duration: number | null
  relations: string | null
  external_links: string | null
  updated_at: string
  /** What kind of title this row is. Absent = 'anime' (objects built from AniList data don't set it; database rows always have it). */
  media_type?: MediaType
  /** TMDB id of a movie / TV row (unique per media_type); anime rows have none. */
  tmdb_id?: number | null
  /** TheTVDB series id of a TV / anime row (what Sonarr knows it by), once looked up. Several anime rows can share one. */
  tvdb_id?: number | null
  /** An anime row: the TheTVDB season this entry is (-1 = not one single season). */
  tvdb_season?: number | null
  /** A movie / TV row: TMDB's original language (ISO 639-1, 'ta' = Tamil). Anime rows have none. */
  original_language?: string | null
}

export interface LibraryEntry {
  id: number
  anime_id: number
  my_status: MyStatus
  my_score: number | null
  progress: number
  rewatch_count: number
  started_at: string | null
  finished_at: string | null
  last_watched_at: string | null
  notes: string | null
  custom_tags: string | null
  source: string
  updated_at: string
}

/** Mirrors electron/tmdb.ts. reason 'no-key' = no TMDB API key set yet (show the setup prompt). */
export interface TmdbFail { ok: false; reason: 'no-key' | 'bad-key' | 'not-found' | 'rate-limit' | 'network' | 'bad-response'; message: string }
/** List entries also carry `release_date`, `votes` and `genre_ids` (TmdbItem); they are never saved. */
export type TmdbItem = Anime & { release_date?: string | null; votes?: number | null; genre_ids?: number[] }
export interface TmdbList { ok: true; items: TmdbItem[]; hasNext: boolean }
/** `number` is the absolute episode number progress is counted in; season / episode are for the SxxEyy label. */
export interface TmdbEpisode { number: number; season: number; episode: number; title: string | null; thumbnail: string | null; airAt: number | null }

// Home server — mirrors electron/home-server.ts.
export type ServerName = 'sonarr' | 'radarr' | 'jellyfin'
export interface ServerServiceView { url: string; hasKey: boolean; outside: boolean; root?: string; rootAnime?: string; rootTamil?: string; profile?: number; profileName?: string; /** Jellyfin: who is watching. */ user?: string }
// Playback from Jellyfin — mirrors electron/jellyfin-play.ts.
/** `lang`: the language tag as the server gives it (null = untagged); `forced`: signs-only subtitles; `sdh`: for the hard of hearing. */
export interface PlayTrack { index: number; label: string; default: boolean; lang?: string | null; forced?: boolean; sdh?: boolean }
export interface PlayInfo {
  ok: true; itemId: string; name: string; sourceId: string; playSessionId: string | null
  /** direct = the file as it is · transcode = converted by the server: one stream that cannot be seeked in. */
  mode: 'direct' | 'transcode'; url: string
  /** Seconds: where to start, and the length (0 = not known). */
  start: number; duration: number
  subtitles: PlayTrack[]; imageSubs: number; audio: PlayTrack[]; audioIndex: number | null
  /** A converted stream: `video` = the picture is re-encoded on the server (heavy), else only sound / packaging · `why`: e.g. "HEVC (H.265) 10-bit video". */
  converting?: { video: boolean; why: string }
}
/** What this PC's player was found to play beyond H.264 / VP9 / AV1. */
export interface PlayCaps { hevc: boolean; hevc10: boolean; /** HEVC above 1080p (up to 2160p). */ uhd: boolean }
export interface PlayFail { ok: false; reason: 'not-set' | 'no-user' | 'unmatched' | 'absent' | 'unsupported' | 'error'; message: string; itemId?: string }
export type ServerConfigView = Record<ServerName, ServerServiceView | null>
export interface ServerFail { ok: false; reason: 'not-set' | 'unreachable' | 'bad-key' | 'not-app' | 'not-found' | 'rejected' | 'exists' | 'bad-response'; message: string }
export interface ServerStatus {
  service: 'sonarr' | 'radarr'
  /** off = that service is not set up · unmatched = no id to look the title up by · absent = not on the server. */
  state: 'off' | 'unmatched' | 'absent' | 'present' | 'error'
  note?: string
  monitored?: boolean
  have?: number
  total?: number
  /** What have / total count: the whole series, the seasons asked for (`seasons`), one season of it, exactly this entry's episodes, or a movie. */
  scope?: 'series' | 'seasons' | 'season' | 'entry' | 'movie'
  season?: number
  seasons?: number[]
  /** Percent done of what is downloading for it; null = nothing is. */
  downloading?: number | null
  /** The longest time left of those downloads ("1.02:03:04", see timeLeft in @/lib/server). */
  timeleft?: string | null
  /** A download of it is stuck (failed, could not be imported, or marked with a warning). */
  attention?: boolean
  /** Episode numbers whose file is on the server (title page only). */
  episodes?: number[]
}
// Disk space, season choice, removing — mirrors electron/home-server.ts and electron/server-space.ts.
/** A root folder and the room on its disk (bytes; null = the server does not say). `low`: under the warning threshold. */
export interface ServerFolderSpace { path: string; accessible: boolean; free: number | null; total: number | null; low: boolean }
/** `ticked`: chosen to begin with · `monitored` / `have`: for a series already on the server. */
export interface ServerSeason { season: number; episodes: number | null; ticked: boolean; monitored?: boolean; have?: number }
export interface ServerPlan {
  ok: true; service: 'sonarr' | 'radarr'; folder: string | null; space: ServerFolderSpace | null
  /** Series only. `exists`: already in Sonarr ("Get more seasons") · `entrySeason`: the season an anime entry is (null = not known) · `releasing`: still coming out. */
  seasons?: ServerSeason[]; exists?: boolean; entrySeason?: number | null; releasing?: boolean
  /** Sonarr 3: seasons cannot be chosen when adding — the whole series is added. */
  wholeOnly?: boolean
}
/** `shared`: it also holds episodes of other entries of the list · `others`: those entries (whole series of an anime entry). */
export interface ServerRemoveOption { scope: 'movie' | 'season' | 'series'; season?: number; files: number; size: number; shared?: boolean; others?: string[] }
export interface ServerCleanSettings { on: boolean; days: number; keepScored: boolean }
export interface ServerCleanView {
  settings: ServerCleanSettings; configured: boolean; batch: number; keepScore: number
  /** It was switched on for other servers than the ones set up now: off until switched on again. */
  paused: boolean
  /** While on: the earliest time of the next run (null = at the next hourly check). */
  nextRun: string | null
  log: { title: string; what: string; size: number; at: string }[]
  /** What the next run would remove (also while it is switched off), and how many more would follow later. */
  preview: { title: string; what: string; size: number; watchedAt: string }[]; more: number
}
// Requests and "Ready to watch" — mirrors electron/server-watch.ts.
export interface ServerTracked { service: 'sonarr' | 'radarr'; ref: number; animeId: number; title: string; at: string; via: 'get' | 'upcoming' | 'pick' }
export interface ServerRecent {
  service: 'sonarr' | 'radarr'; ref: number; tmdbId: number | null; title: string; at: string; episodes: number; detail: string | null
  /** The library row it is (0 = none saved yet). */
  animeId: number; mediaType: MediaType; cover: string | null
}
export interface ServerQueueItem {
  service: 'sonarr' | 'radarr'; id: number; refId: number | null; season: number | null; title: string; detail: string | null
  percent: number; size: number; sizeleft: number; timeleft: string | null; status: string; warning: boolean; message: string | null
}

export interface AnimeWithEntry extends Anime {
  entry?: LibraryEntry
}

export interface AiringScheduleItem {
  id: number
  anime_id: number
  episode: number
  airing_at: string
  state: 'scheduled' | 'delayed' | 'break'
}

export interface FranchiseWatch {
  id: number
  root_anime_id: number
  related_anime_id: number
  relation_type: string
  release_status: string
  start_date: string | null
  surfaced_at: string
  state: 'watching' | 'muted' | 'dismissed'
}

export interface PendingReview {
  id: number
  anime_id: number
  detected_range: string
  source_url_host: string
  state: 'pending' | 'reviewed' | 'dismissed'
  detected_at: string
}

export interface WatchEvent {
  id: number
  anime_id: number
  episode: number
  source: 'browser' | 'manual' | 'file' | 'bulk' | 'history' | 'in-app' | 'in-app · sub' | 'in-app · dub' | 'in-app · home server'
  watched_at: string
}

export interface CalendarDay {
  date: string
  items: CalendarItem[]
}

export interface CalendarItem {
  anime: Anime
  episode: number
  airing_at: string
  state: string
  entry?: LibraryEntry
}

export interface Recommendation {
  anime: Anime
  reason: string
  score: number
}

// AniList API types
export interface AniListMedia {
  id: number
  idMal: number | null
  title: { romaji: string; english: string | null; native: string | null }
  coverImage: { large: string; extraLarge: string | null; color: string | null }
  bannerImage: string | null
  episodes: number | null
  status: string
  season: string | null
  seasonYear: number | null
  studios: { nodes: { name: string }[] }
  genres: string[]
  tags: { name: string; rank: number }[]
  description: string | null
  meanScore: number | null
  format: string | null
  source: string | null
  duration: number | null
  relations: {
    edges: {
      relationType: string
      node: { id: number; idMal: number | null; title: { romaji: string }; status: string; coverImage: { large: string } }
    }[]
  }
  externalLinks: { url: string; site: string; type: string }[]
  recommendations: {
    nodes: { mediaRecommendation: { id: number; title: { romaji: string }; coverImage: { large: string }; meanScore: number | null } | null; rating: number }[]
  }
  nextAiringEpisode: { episode: number; airingAt: number } | null
  airingSchedule: { nodes: { episode: number; airingAt: number }[] }
  startDate: { year: number | null; month: number | null; day: number | null }
}

// IPC API types (electron preload bridge)
export interface ElectronAPI {
  db: {
    getAllAnime: () => Promise<Anime[]>
    getAnime: (id: number) => Promise<Anime | null>
    getAnimeByMalId: (malId: number) => Promise<Anime | null>
    getAnimeByAnilistId: (anilistId: number) => Promise<Anime | null>
    upsertAnime: (anime: Omit<Anime, 'id' | 'updated_at'> & { id?: number }) => Promise<number>
    getLibrary: () => Promise<(Anime & { entry: LibraryEntry })[]>
    getLibraryEntry: (animeId: number) => Promise<LibraryEntry | null>
    upsertLibraryEntry: (entry: Partial<LibraryEntry> & { anime_id: number }) => Promise<number>
    deleteLibraryEntry: (animeId: number) => Promise<void>
    /** Many entries, one disk write. `patch: null` removes the entry. */
    bulkLibrary: (ops: { anime_id: number; patch: Partial<LibraryEntry> | null }[]) => Promise<{ done: number; failed: number }>
    /** `latest`: also each title's last row before `from` (its latest aired episode), for Up Next. */
    getAiringSchedule: (from: string, to: string, latest?: boolean) => Promise<(AiringScheduleItem & { anime: Anime })[]>
    upsertAiringSchedule: (item: Omit<AiringScheduleItem, 'id'>) => Promise<void>
    getFranchiseWatches: () => Promise<(FranchiseWatch & { root: Anime; related: Anime })[]>
    upsertFranchiseWatch: (fw: Omit<FranchiseWatch, 'id' | 'surfaced_at'>) => Promise<void>
    updateFranchiseWatchState: (id: number, state: 'watching' | 'muted' | 'dismissed') => Promise<void>
    addWatchEvent: (event: Omit<WatchEvent, 'id'>) => Promise<void>
    getWatchEvents: (animeId: number) => Promise<WatchEvent[]>
    addNotInterested: (animeId: number, reason?: string) => Promise<void>
    getNotInterested: () => Promise<number[]>
    exportData: () => Promise<string>
    importData: (json: string) => Promise<{ imported: number; skipped?: number; error?: string }>
    getStats: () => Promise<{
      /** Titles in the library per media type. */
      byType: Partial<Record<MediaType, number>>
      totalAnime: number; totalEpisodes: number; totalHours: number
      byStatus: Record<string, number>; byGenre: { genre: string; count: number }[]; byStudio: { studio: string; count: number }[]
      scoreDistribution: { score: number; count: number }[]; byYear: { year: number; count: number }[]
      recentlyCompleted: Anime[]; meanScore: number | null; epsPerWeek: number; heatmap: Record<string, number>
      /** Every local day ('YYYY-MM-DD') with a watched episode, all time. */
      activeDays: string[]
    }>
    /** Rows for the year in review; feed them to wrapped() in @/lib/stats. */
    getWrapped: (year: number) => Promise<import('@/lib/stats').WrappedRows>
    search: (query: string) => Promise<Anime[]>
    getAppState: (key: string) => Promise<string | null>
    setAppState: (key: string, value: string) => Promise<void>
  }
  stream: {
    resolveEpisode: (title: string, ep: number, opts?: { titleEn?: string; providerId?: string; excludeOrigins?: string[]; audio?: 'sub' | 'dub'; anilistId?: number }) => Promise<ResolveResult>
    getSkipTimes: (malId: number, ep: number, duration?: number) => Promise<SkipTime[]>
    learnFromUrl: (title: string, url: string, ep: number) => Promise<{ providerId: string; onEpisode: boolean; episode?: number; redirect?: string; audio?: 'sub' | 'dub' } | null>
    reportFailure: (url: string, reason: string) => Promise<void>
    episodeCount: (title: string, audio: 'sub' | 'dub', opts?: { titleEn?: string; anilistId?: number }) => Promise<number | null>
    useLink: (title: string, url: string, ep: number, opts?: { titleEn?: string; anilistId?: number; audio?: 'sub' | 'dub' }) => Promise<{ ok: boolean; message: string; url?: string; providerId?: string; audioOnPage?: boolean; audio?: 'sub' | 'dub'; audioFallback?: boolean; isSearch?: boolean }>
    clearCache: (title?: string) => Promise<void>
    prefetch: (title: string, titleEn?: string) => Promise<void>
    cancelPrefetch: (title: string) => Promise<void>
    player: {
      (webContentsId: number, cmd: { type: 'state'; prefs?: { rate?: number; mode?: 'max' | 'auto'; subs?: { on: boolean; lang: string }; audio?: 'sub' | 'dub'; flags?: { autoplay: boolean; autoSkip: boolean } } }): Promise<PlayerState | null>
      (webContentsId: number, cmd: { type: 'rate'; rate: number }): Promise<boolean | null>
      (webContentsId: number, cmd: { type: 'quality'; mode: 'max' | 'auto' | 'manual'; index?: number }): Promise<boolean | null>
      (webContentsId: number, cmd: { type: 'seek'; time: number }): Promise<boolean | null>
      (webContentsId: number, cmd: { type: 'fullscreen' }): Promise<boolean | null>
      (webContentsId: number, cmd: { type: 'videoOnly'; on: boolean }): Promise<boolean | null>
      /** Resolves true when the video is paused afterwards. */
      (webContentsId: number, cmd: { type: 'pause' | 'playpause' }): Promise<boolean | null>
      /** 'on' | 'off' | 'error: …'; null = no video. */
      (webContentsId: number, cmd: { type: 'pip' }): Promise<string | null>
    }
    /** Saves the current frame to Pictures\\Home Media. The video itself can be protected: then `via: 'capture'` = its on-screen box was captured, `'page'` = the whole player page. */
    screenshot: (webContentsId: number, meta: { show: string; ep: number; view?: { x: number; y: number; w: number; h: number } }) => Promise<{ ok: boolean; path?: string; via?: 'frame' | 'capture' | 'page'; message?: string }>
    onBlocked: (callback: (info: { kind: string; detail: string }) => void) => () => void
  }
  sources: {
    snapshot: () => Promise<SourcesSnapshot>
    refreshManifest: () => Promise<{ ok: boolean; message: string }>
    discover: (providerId?: string) => Promise<{ found: string[] }>
    recheck: (origin?: string) => Promise<void>
    approve: (origin: string, approved: boolean) => Promise<boolean>
    removeDomain: (origin: string) => Promise<void>
    addDomain: (providerId: string, url: string) => Promise<{ ok: boolean; message: string }>
    addProvider: (input: { name: string; url: string; searchPath?: string; layout: 'gogo' | 'generic' }) => Promise<{ ok: boolean; message: string }>
    removeProvider: (id: string) => Promise<void>
    addSiteByLink: (url: string) => Promise<{ ok: boolean; message: string; providerId?: string; searchVerified?: boolean }>
    testSearch: (id: string, title: string) => Promise<{ ok: boolean; message: string; url?: string }>
    setProvider: (id: string, pref: { enabled?: boolean }) => Promise<void>
    moveProvider: (id: string, dir: -1 | 1) => Promise<void>
    setOptions: (opts: { manifestUrl?: string; adblock?: boolean; strictApproval?: boolean; safeBrowsingKey?: string | null }) => Promise<void>
    onChanged: (callback: () => void) => () => void
  }
  fs: {
    /** Asks for a file (the main process shows the dialog) and returns its text (a .gz unzipped); null = cancelled. */
    openText: (filters?: { name: string; extensions: string[] }[]) => Promise<string | null>
    /** Asks where to save (the main process shows the dialog) and writes `content` there; false = cancelled. */
    saveText: (defaultName: string, content: string, filters?: { name: string; extensions: string[] }[]) => Promise<boolean>
  }
  accounts: {
    status: () => Promise<AccountsStatus>
    setClientId: (service: 'anilist' | 'mal', clientId: string) => Promise<AccountsStatus>
    login: (service: 'anilist' | 'mal') => Promise<{ ok: boolean; message: string }>
    logout: (service: 'anilist' | 'mal') => Promise<AccountsStatus>
    /** `message` is set when nothing was sent because another sync is running. */
    syncAll: () => Promise<AccountsStatus & { pushed: number; message?: string }>
    /** Compare the site's list with the library; changes nothing. */
    pullPreview: (service: 'anilist' | 'mal') => Promise<PullPreview | PullError>
    /** Fetch and compare again, back up the database, then write the result. Returns before anything is sent to the site: see onPushDone. */
    pullApply: (service: 'anilist' | 'mal') => Promise<PullApplied | PullError>
    /** The shows a pullApply had to send (`sending`) have all been tried. */
    onPushDone: (callback: (result: { service: 'anilist' | 'mal'; sent: number; failed: number }) => void) => () => void
  }
  /** Movies and TV shows (TMDB). Requests are made by the main process; the API key never reaches the renderer. */
  tmdb: {
    status: () => Promise<{ hasKey: boolean }>
    /** Saves the key ('' removes it) and checks it with TMDB. A rejected key is not kept. */
    setKey: (key: string) => Promise<{ ok: boolean; hasKey: boolean; message: string }>
    /** type '' = movies and TV together. Items are rows that may not be saved yet (`id` 0). */
    search: (query: string, type?: 'movie' | 'tv' | '', page?: number) => Promise<TmdbList | TmdbFail>
    /** Trending this week or popular. */
    browse: (kind: 'trending' | 'popular' | 'new' | 'upcoming' | 'genre', type?: 'movie' | 'tv' | '', page?: number, genre?: number) => Promise<TmdbList | TmdbFail>
    /** TMDB's recommendations (or similar titles) for a title, by TMDB id. */
    related: (type: 'movie' | 'tv', tmdbId: number, which?: 'recommendations' | 'similar') => Promise<TmdbList | TmdbFail>
    /** Tamil lists: popular movies, new releases in India (last 60 days), upcoming in India, popular TV. */
    tamil: (kind: 'popular' | 'new' | 'upcoming' | 'tv', page?: number) => Promise<TmdbList | TmdbFail>
    /**
     * One page of a franchise's titles (src/lib/collections.ts sources), merged, each once. Page 1 has the complete
     * sources whole; later pages only more of the company / keyword lists. `total` (page 1): titles by type in the franchise.
     */
    collection: (sources: import('@/lib/collections').CollectionSource[], page?: number, sort?: 'release' | 'newest' | 'popular', only?: '' | 'movie' | 'tv') =>
      Promise<(TmdbList & { total?: { movie: number; tv: number } }) | TmdbFail>
    /** The actor in most of these (finished) titles and their popular movies; person null when no one is in two. */
    starring: (titles: { type: 'movie' | 'tv'; id: number }[]) => Promise<(TmdbList & { person: { id: number; name: string } | null }) | TmdbFail>
    /** Local row id for a TMDB title: the saved row, or fetched and saved now. */
    ensure: (type: 'movie' | 'tv', tmdbId: number) => Promise<{ ok: true; id: number } | TmdbFail>
    /** The pop-out card's extras (electron/trailer.ts); null without a key or when TMDB cannot answer. */
    preview: (type: 'movie' | 'tv', tmdbId: number) => Promise<{ year: string | null; rating: string | null; length: string | null; genres: string[]; trailer: string | null } | null>
    /** Episodes of a saved TV show (local row id) in watch order; [] for anything else. */
    episodes: (animeId: number) => Promise<TmdbEpisode[]>
    /** Refresh the library's unfinished movies / shows (air and release dates). Does nothing without a key. */
    sync: () => Promise<{ synced: number; notifications: { title: string; body: string; animeId: number }[] }>
  }
  /** Home server (Sonarr, Radarr, Jellyfin). Requests are made by the main process; API keys never reach the renderer. */
  server: {
    config: () => Promise<ServerConfigView>
    /** Saves the address and key ('' address removes the service; '' key keeps the saved one while the address is unchanged) and tries them. */
    save: (service: ServerName, input: { url: string; key?: string; outside?: boolean }) => Promise<{ ok: boolean; message: string; config: ServerConfigView }>
    setOptions: (service: 'sonarr' | 'radarr', options: { root?: string; rootAnime?: string; rootTamil?: string; profile?: number; profileName?: string }) => Promise<ServerConfigView>
    /** Is it reachable, is the key right, is it that app. For Jellyfin also its libraries. */
    test: (service: ServerName) => Promise<{ ok: true; name: string; version: string; jellyfin?: { libraries: { name: string; type: string | null }[]; counts: { movies: number; series: number; episodes: number } } } | ServerFail>
    options: (service: 'sonarr' | 'radarr') => Promise<{ ok: true; roots: ServerFolderSpace[]; profiles: { id: number; name: string }[] } | ServerFail>
    /** One title (local row id), fully looked up. null = no such row. */
    status: (animeId: number) => Promise<ServerStatus | null>
    /** Many titles in one go; only those that are on the server are in the answer. {} when no server is set up. */
    statuses: (animeIds: number[]) => Promise<Record<number, ServerStatus>>
    /** Add the title to Sonarr / Radarr and start a search. Ask the user first. A series: only `seasons` are fetched (none given = the default choice); `future` = also what comes out later. */
    request: (animeId: number, options?: { seasons?: number[]; future?: boolean; via?: 'get' | 'upcoming' | 'pick' }) => Promise<{ ok: true; message: string } | ServerFail>
    /** Added to My List (the entry is written first): asks the server for it — a movie from Radarr, a series' next 2 unwatched episodes from Sonarr. `server` false = only listed (no server, or not set up for it). */
    listAdd: (animeId: number) => Promise<{ ok: true; server: boolean; message: string } | ServerFail>
    /** Removed from My List: stops further downloads. `onServer`: the server has it — ask keep or delete. */
    listRemove: (animeId: number) => Promise<{ ok: true; onServer: boolean; service?: 'sonarr' | 'radarr'; message: string } | (ServerFail & { onServer?: boolean; service?: 'sonarr' | 'radarr' })>
    /** What a request would do: the folder, the room on its disk and, for a series, the seasons to choose from. */
    plan: (animeId: number) => Promise<ServerPlan | ServerFail>
    /** A series already in Sonarr: watch for these seasons too and search for them. */
    moreSeasons: (animeId: number, seasons: number[]) => Promise<{ ok: true; message: string } | ServerFail>
    /** What "Remove from server" can delete, as the server has it now. */
    removePlan: (animeId: number) => Promise<{ ok: true; service: 'sonarr' | 'radarr'; title: string; options: ServerRemoveOption[]; /** A download of it is in the queue. */ downloading?: boolean } | ServerFail>
    /** The automatic clean-up removed these from the server (or left a season switched off with its files). Returns the unsubscribe. */
    onCleaned: (callback: (removed: { title: string; what: string; size: number; at: string }[]) => void) => () => void
    /** Delete from the server (files included). Cannot be undone; the library entry is not touched. */
    remove: (animeId: number, scope: 'movie' | 'season' | 'series', season?: number) => Promise<{ ok: true; message: string } | ServerFail>
    /** Removing watched titles automatically: settings, the log and what it would remove now. */
    clean: () => Promise<ServerCleanView>
    setClean: (settings: ServerCleanSettings) => Promise<ServerCleanView>
    queue: (fresh?: boolean) => Promise<{ configured: boolean; items: ServerQueueItem[]; errors: { service: string; message: string }[] }>
    /** What was imported in the last two weeks, per title, newest first. */
    recent: () => Promise<{ ok: true; configured: boolean; items: ServerRecent[] } | ServerFail>
    /** Requests made from Home Media, movies said "Not interested" to (TMDB ids), and whether "ready" notifications are on. */
    tracked: () => Promise<{ requests: ServerTracked[]; rejected: number[]; notify: boolean }>
    /** Forget a request; `notInterested` (a movie): never picked automatically again. */
    dismiss: (service: 'sonarr' | 'radarr', ref: number, notInterested?: boolean) => Promise<boolean>
    setNotify: (on: boolean) => Promise<boolean>
    /** Titles were matched with the server in the background: an earlier `statuses` answer is out of date. Returns the unsubscribe. */
    onChanged: (callback: () => void) => () => void
  }
  /** Playing your own files from Jellyfin. The stream address has no key in it: the main process adds it to the request. */
  play: {
    /** Jellyfin's users and who is watching (the one picked, or the only one). */
    users: () => Promise<{ ok: true; users: { id: string; name: string }[]; user: string | null } | PlayFail>
    setUser: (userId: string) => Promise<ServerConfigView>
    /** Which of these rows are in the Jellyfin library. {} when Jellyfin is not set up, has no user chosen or does not answer. */
    available: (animeIds: number[]) => Promise<Record<number, true>>
    /** TMDB ids with a file on the server (Jellyfin movies and shows, Radarr movies with a file): the "On your server" badge. */
    onServer: () => Promise<{ movie: number[]; tv: number[] }>
    /** `resume`: Home Media's saved position · `seek`: start there instead · `itemId`: the copy that is playing (a stream being replaced stays with it) · `audio` + `sourceId`: switch the audio track · `convert`: never the file as it is. */
    open: (animeId: number, episode: number, options?: { resume?: { t: number; d: number } | null; seek?: number; itemId?: string; audio?: number; sourceId?: string; convert?: boolean; caps?: PlayCaps }) => Promise<PlayInfo | PlayFail>
    report: (kind: 'start' | 'progress' | 'stop', report: { itemId: string; sourceId: string; playSessionId: string | null; position: number; paused: boolean; mode: 'direct' | 'transcode'; watched?: boolean }) => Promise<boolean>
    played: (itemId: string) => Promise<boolean>
    /** A text subtitle track as WebVTT (null = could not be loaded). `from`: second the stream was started at. */
    subtitle: (itemId: string, sourceId: string, index: number, from?: number) => Promise<string | null>
    openWeb: (itemId: string) => Promise<boolean>
  }
  update: {
    state: () => Promise<UpdateState>
    /** Asks GitHub for the latest release. Never throws for offline / no release: see `status` and `message`. */
    check: () => Promise<UpdateState>
    /** Opens the release page in the browser (the app itself never downloads or runs an installer). */
    install: () => Promise<UpdateState>
    onState: (callback: (state: UpdateState) => void) => () => void
  }
  app: {
    getDataPath: () => Promise<string>
    setFullscreen: (on: boolean) => Promise<void>
    /** Hold / release the keyboard media keys (play-pause, next, previous) for the Watch page. */
    setMediaKeys: (on: boolean) => Promise<void>
    /** Window background colour for the resolved theme (the native title bar keeps following Windows). */
    setTheme: (theme: 'dark' | 'light') => Promise<void>
    onMediaKey: (callback: (key: 'playpause' | 'next' | 'previous') => void) => () => void
    /** Ctrl+K pressed while focus is inside the player's webview (the app window never sees that key). */
    onOpenPalette: (callback: () => void) => () => void
    /** A notification was clicked: show this page. */
    onOpen: (callback: (path: string) => void) => () => void
    onDeepLink: (callback: (url: string) => void) => void
  }
}

declare global {
  interface Window {
    api: ElectronAPI
  }
}

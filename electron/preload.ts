import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('api', {
  db: {
    getAllAnime: () => ipcRenderer.invoke('db:getAllAnime'),
    getAnime: (id: number) => ipcRenderer.invoke('db:getAnime', id),
    getAnimeByMalId: (malId: number) => ipcRenderer.invoke('db:getAnimeByMalId', malId),
    getAnimeByAnilistId: (anilistId: number) => ipcRenderer.invoke('db:getAnimeByAnilistId', anilistId),
    upsertAnime: (data: any) => ipcRenderer.invoke('db:upsertAnime', data),
    getLibrary: () => ipcRenderer.invoke('db:getLibrary'),
    getLibraryEntry: (animeId: number) => ipcRenderer.invoke('db:getLibraryEntry', animeId),
    upsertLibraryEntry: (data: any) => ipcRenderer.invoke('db:upsertLibraryEntry', data),
    deleteLibraryEntry: (animeId: number) => ipcRenderer.invoke('db:deleteLibraryEntry', animeId),
    bulkLibrary: (ops: any[]) => ipcRenderer.invoke('db:bulkLibrary', ops),
    getAiringSchedule: (from: string, to: string) => ipcRenderer.invoke('db:getAiringSchedule', from, to),
    upsertAiringSchedule: (data: any) => ipcRenderer.invoke('db:upsertAiringSchedule', data),
    getFranchiseWatches: () => ipcRenderer.invoke('db:getFranchiseWatches'),
    upsertFranchiseWatch: (data: any) => ipcRenderer.invoke('db:upsertFranchiseWatch', data),
    updateFranchiseWatchState: (id: number, state: string) => ipcRenderer.invoke('db:updateFranchiseWatchState', id, state),
    addWatchEvent: (data: any) => ipcRenderer.invoke('db:addWatchEvent', data),
    getWatchEvents: (animeId: number) => ipcRenderer.invoke('db:getWatchEvents', animeId),
    addNotInterested: (animeId: number, reason?: string) => ipcRenderer.invoke('db:addNotInterested', animeId, reason),
    getNotInterested: () => ipcRenderer.invoke('db:getNotInterested'),
    exportData: () => ipcRenderer.invoke('db:exportData'),
    importData: (json: string) => ipcRenderer.invoke('db:importData', json),
    getStats: () => ipcRenderer.invoke('db:getStats'),
    getWrapped: (year: number) => ipcRenderer.invoke('db:getWrapped', year),
    search: (query: string) => ipcRenderer.invoke('db:search', query),
    getAppState: (key: string) => ipcRenderer.invoke('db:getAppState', key),
    setAppState: (key: string, value: string) => ipcRenderer.invoke('db:setAppState', key, value),
  },
  fs: {
    selectFile: (filters?: any[]) => ipcRenderer.invoke('fs:selectFile', filters),
    readFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath),
    selectSavePath: (defaultName?: string, filters?: any[]) => ipcRenderer.invoke('fs:selectSavePath', defaultName, filters),
    writeFile: (filePath: string, content: string) => ipcRenderer.invoke('fs:writeFile', filePath, content),
  },
  stream: {
    resolveEpisode: (title: string, ep: number, opts?: { titleEn?: string; providerId?: string; excludeOrigins?: string[]; audio?: 'sub' | 'dub'; anilistId?: number }) =>
      ipcRenderer.invoke('stream:resolveEpisode', title, ep, opts),
    getSkipTimes: (malId: number, ep: number, duration?: number) => ipcRenderer.invoke('stream:getSkipTimes', malId, ep, duration),
    learnFromUrl: (title: string, url: string, ep: number) => ipcRenderer.invoke('stream:learnFromUrl', title, url, ep),
    reportFailure: (url: string, reason: string) => ipcRenderer.invoke('stream:reportFailure', url, reason),
    useLink: (title: string, url: string, ep: number, opts?: { titleEn?: string; anilistId?: number; audio?: 'sub' | 'dub' }) => ipcRenderer.invoke('stream:useLink', title, url, ep, opts),
    episodeCount: (title: string, audio: 'sub' | 'dub', opts?: { titleEn?: string; anilistId?: number }) => ipcRenderer.invoke('stream:episodeCount', title, audio, opts),
    clearCache: (title?: string) => ipcRenderer.invoke('stream:clearCache', title),
    prefetch: (title: string, titleEn?: string) => ipcRenderer.invoke('stream:prefetch', title, titleEn),
    cancelPrefetch: (title: string) => ipcRenderer.invoke('stream:cancelPrefetch', title),
    player: (webContentsId: number, cmd: unknown) => ipcRenderer.invoke('stream:player', webContentsId, cmd),
    screenshot: (webContentsId: number, meta: { show: string; ep: number; view?: { x: number; y: number; w: number; h: number } }) => ipcRenderer.invoke('stream:screenshot', webContentsId, meta),
    onBlocked: (callback: (info: { kind: string; detail: string }) => void) => {
      const fn = (_e: unknown, info: { kind: string; detail: string }) => callback(info)
      ipcRenderer.on('stream:blocked', fn)
      return () => { ipcRenderer.removeListener('stream:blocked', fn) }
    },
  },
  sources: {
    snapshot: () => ipcRenderer.invoke('sources:snapshot'),
    refreshManifest: () => ipcRenderer.invoke('sources:refreshManifest'),
    discover: (providerId?: string) => ipcRenderer.invoke('sources:discover', providerId),
    recheck: (origin?: string) => ipcRenderer.invoke('sources:recheck', origin),
    approve: (origin: string, approved: boolean) => ipcRenderer.invoke('sources:approve', origin, approved),
    removeDomain: (origin: string) => ipcRenderer.invoke('sources:removeDomain', origin),
    addDomain: (providerId: string, url: string) => ipcRenderer.invoke('sources:addDomain', providerId, url),
    addProvider: (input: { name: string; url: string; searchPath?: string; layout: 'gogo' | 'generic' }) => ipcRenderer.invoke('sources:addProvider', input),
    removeProvider: (id: string) => ipcRenderer.invoke('sources:removeProvider', id),
    addSiteByLink: (url: string) => ipcRenderer.invoke('sources:addSiteByLink', url),
    testSearch: (id: string, title: string) => ipcRenderer.invoke('sources:testSearch', id, title),
    setProvider: (id: string, pref: { enabled?: boolean }) => ipcRenderer.invoke('sources:setProvider', id, pref),
    moveProvider: (id: string, dir: -1 | 1) => ipcRenderer.invoke('sources:moveProvider', id, dir),
    setOptions: (opts: { manifestUrl?: string; adblock?: boolean; strictApproval?: boolean; safeBrowsingKey?: string | null }) =>
      ipcRenderer.invoke('sources:setOptions', opts),
    onChanged: (callback: () => void) => {
      const fn = () => callback()
      ipcRenderer.on('stream:stateChanged', fn)
      return () => { ipcRenderer.removeListener('stream:stateChanged', fn) }
    },
  },
  accounts: {
    status: () => ipcRenderer.invoke('accounts:status'),
    setClientId: (service: 'anilist' | 'mal', clientId: string) => ipcRenderer.invoke('accounts:setClientId', service, clientId),
    login: (service: 'anilist' | 'mal') => ipcRenderer.invoke('accounts:login', service),
    logout: (service: 'anilist' | 'mal') => ipcRenderer.invoke('accounts:logout', service),
    syncAll: () => ipcRenderer.invoke('accounts:syncAll'),
    pullPreview: (service: 'anilist' | 'mal') => ipcRenderer.invoke('accounts:pullPreview', service),
    pullApply: (service: 'anilist' | 'mal') => ipcRenderer.invoke('accounts:pullApply', service),
    onPushDone: (callback: (result: unknown) => void) => {
      const fn = (_e: unknown, result: unknown) => callback(result)
      ipcRenderer.on('accounts:pushDone', fn)
      return () => { ipcRenderer.removeListener('accounts:pushDone', fn) }
    },
  },
  tmdb: {
    status: () => ipcRenderer.invoke('tmdb:status'),
    setKey: (key: string) => ipcRenderer.invoke('tmdb:setKey', key),
    search: (query: string, type?: string, page?: number) => ipcRenderer.invoke('tmdb:search', query, type, page),
    browse: (kind: string, type?: string, page?: number, genre?: number) => ipcRenderer.invoke('tmdb:browse', kind, type, page, genre),
    related: (type: string, id: number, which?: string) => ipcRenderer.invoke('tmdb:related', type, id, which),
    tamil: (kind: string, page?: number) => ipcRenderer.invoke('tmdb:tamil', kind, page),
    collection: (sources: unknown, page?: number, sort?: string, only?: string) => ipcRenderer.invoke('tmdb:collection', sources, page, sort, only),
    starring: (titles: { type: string; id: number }[]) => ipcRenderer.invoke('tmdb:starring', titles),
    ensure: (type: string, tmdbId: number) => ipcRenderer.invoke('tmdb:ensure', type, tmdbId),
    preview: (type: string, tmdbId: number) => ipcRenderer.invoke('tmdb:preview', type, tmdbId),
    episodes: (animeId: number) => ipcRenderer.invoke('tmdb:episodes', animeId),
    sync: () => ipcRenderer.invoke('tmdb:sync'),
  },
  server: {
    config: () => ipcRenderer.invoke('server:config'),
    save: (service: string, input: { url: string; key?: string; outside?: boolean }) => ipcRenderer.invoke('server:save', service, input),
    setOptions: (service: string, options: unknown) => ipcRenderer.invoke('server:setOptions', service, options),
    test: (service: string) => ipcRenderer.invoke('server:test', service),
    options: (service: string) => ipcRenderer.invoke('server:options', service),
    status: (animeId: number) => ipcRenderer.invoke('server:status', animeId),
    statuses: (animeIds: number[]) => ipcRenderer.invoke('server:statuses', animeIds),
    request: (animeId: number, options?: unknown) => ipcRenderer.invoke('server:request', animeId, options),
    listAdd: (animeId: number) => ipcRenderer.invoke('list:add', animeId),
    listRemove: (animeId: number) => ipcRenderer.invoke('list:remove', animeId),
    plan: (animeId: number) => ipcRenderer.invoke('server:plan', animeId),
    moreSeasons: (animeId: number, seasons: number[]) => ipcRenderer.invoke('server:moreSeasons', animeId, seasons),
    removePlan: (animeId: number) => ipcRenderer.invoke('server:removePlan', animeId),
    remove: (animeId: number, scope: string, season?: number) => ipcRenderer.invoke('server:remove', animeId, scope, season),
    clean: () => ipcRenderer.invoke('server:clean'),
    setClean: (settings: unknown) => ipcRenderer.invoke('server:setClean', settings),
    queue: (fresh?: boolean) => ipcRenderer.invoke('server:queue', fresh),
    recent: () => ipcRenderer.invoke('server:recent'),
    tracked: () => ipcRenderer.invoke('server:tracked'),
    dismiss: (service: string, ref: number, notInterested?: boolean) => ipcRenderer.invoke('server:dismiss', service, ref, notInterested),
    setNotify: (on: boolean) => ipcRenderer.invoke('server:setNotify', on),
    onChanged: (callback: () => void) => {
      const fn = () => callback()
      ipcRenderer.on('server:changed', fn)
      return () => { ipcRenderer.removeListener('server:changed', fn) }
    },
    onCleaned: (callback: (removed: unknown) => void) => {
      const fn = (_e: unknown, removed: unknown) => callback(removed)
      ipcRenderer.on('server:cleaned', fn)
      return () => { ipcRenderer.removeListener('server:cleaned', fn) }
    },
  },
  play: {
    users: () => ipcRenderer.invoke('play:users'),
    setUser: (userId: string) => ipcRenderer.invoke('play:setUser', userId),
    available: (animeIds: number[]) => ipcRenderer.invoke('play:available', animeIds),
    onServer: () => ipcRenderer.invoke('play:onServer'),
    open: (animeId: number, episode: number, options?: unknown) => ipcRenderer.invoke('play:open', animeId, episode, options),
    report: (kind: string, report: unknown) => ipcRenderer.invoke('play:report', kind, report),
    played: (itemId: string) => ipcRenderer.invoke('play:played', itemId),
    subtitle: (itemId: string, sourceId: string, index: number, from?: number) => ipcRenderer.invoke('play:subtitle', itemId, sourceId, index, from),
    openWeb: (itemId: string) => ipcRenderer.invoke('play:openWeb', itemId),
  },
  update: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    install: () => ipcRenderer.invoke('update:install'),
    onState: (callback: (state: unknown) => void) => {
      const fn = (_e: unknown, state: unknown) => callback(state)
      ipcRenderer.on('update:state', fn)
      return () => { ipcRenderer.removeListener('update:state', fn) }
    },
  },
  app: {
    getDataPath: () => ipcRenderer.invoke('app:getDataPath'),
    setFullscreen: (on: boolean) => ipcRenderer.invoke('app:setFullscreen', on),
    setMediaKeys: (on: boolean) => ipcRenderer.invoke('app:setMediaKeys', on),
    setTheme: (theme: string) => ipcRenderer.invoke('app:setTheme', theme),
    onMediaKey: (callback: (key: 'playpause' | 'next' | 'previous') => void) => {
      const fn = (_e: unknown, key: 'playpause' | 'next' | 'previous') => callback(key)
      ipcRenderer.on('media-key', fn)
      return () => { ipcRenderer.removeListener('media-key', fn) }
    },
    onOpen: (callback: (path: string) => void) => {
      const fn = (_e: unknown, path: string) => callback(path)
      ipcRenderer.on('app:open', fn)
      return () => { ipcRenderer.removeListener('app:open', fn) }
    },
    onOpenPalette: (callback: () => void) => {
      const fn = () => callback()
      ipcRenderer.on('open-palette', fn)
      return () => { ipcRenderer.removeListener('open-palette', fn) }
    },
    onDeepLink: (callback: (url: string) => void) => {
      ipcRenderer.removeAllListeners('deep-link')
      ipcRenderer.on('deep-link', (_event, url) => callback(url))
    },
  },
})

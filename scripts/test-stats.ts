// Tests for the stats branch: streaks, year in review, command palette, update check. Run: npm run test:stats
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { compareVersions, isNewer, isAllowedDownloadUrl, safeAssetName, pickInstaller, download, parseDigest, isUpdateTempDir, removeOldDownloads, fileMatches, type Installer } from '../electron/updater'
import { progressAfterWatching } from '../src/lib/progress'
import { dayKey, parseDay, streaks, wrapped, parseGenres, type WrappedShow, type WrappedRows } from '../src/lib/stats'
import { ACTIONS, continueActions, filterActions, moveIndex } from '../src/lib/palette'
import { NAV } from '../src/lib/nav'
import { pickUserData } from '../electron/user-data'
import type { AnimeWithEntry } from '../src/types'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}

console.log('\n[Streaks]')
test('no days → 0 / 0', () => assert.deepEqual(streaks([], '2026-12-04'), { current: 0, longest: 0 }))
test('run ending today', () => assert.deepEqual(streaks(['2026-12-02', '2026-12-03', '2026-12-04'], '2026-12-04'), { current: 3, longest: 3 }))
test('nothing watched yet today: yesterday keeps the streak alive', () =>
  assert.deepEqual(streaks(['2026-12-01', '2026-12-02', '2026-12-03'], '2026-12-04'), { current: 3, longest: 3 }))
test('last watched two days ago: streak is over, longest remains', () =>
  assert.deepEqual(streaks(['2026-12-01', '2026-12-02'], '2026-12-04'), { current: 0, longest: 2 }))
test('longest is an older run; order and duplicates do not matter', () =>
  assert.deepEqual(streaks(['2026-12-04', '2026-11-03', '2026-11-01', '2026-11-02', '2026-11-02', '2026-11-04'], '2026-12-04'), { current: 1, longest: 4 }))
test('runs cross month, year and leap-day boundaries', () => {
  assert.deepEqual(streaks(['2026-11-30', '2026-12-01'], '2026-12-01'), { current: 2, longest: 2 })
  assert.deepEqual(streaks(['2025-12-31', '2026-01-01'], '2026-01-01'), { current: 2, longest: 2 })
  assert.deepEqual(streaks(['2028-02-28', '2028-02-29', '2028-03-01'], '2028-03-01'), { current: 3, longest: 3 })
  assert.deepEqual(streaks(['2026-02-28', '2026-03-01'], '2026-03-01'), { current: 2, longest: 2 })
})
test('a gap of one day splits the run', () =>
  assert.deepEqual(streaks(['2026-12-01', '2026-12-02', '2026-12-04'], '2026-12-04'), { current: 1, longest: 2 }))
test('malformed days are ignored', () =>
  assert.deepEqual(streaks(['', 'nope', '2026-02-31', '0000-00-00', '2026-12-04'], '2026-12-04'), { current: 1, longest: 1 }))
test('dayKey is the LOCAL calendar day, not the UTC one', () => {
  // Built from local parts, so this holds in any time zone: 23:30 and 00:30 local are different days.
  assert.equal(dayKey(new Date(2026, 11, 4, 23, 30)), '2026-12-04')
  assert.equal(dayKey(new Date(2026, 11, 5, 0, 30)), '2026-12-05')
  assert.equal(dayKey(new Date(2026, 0, 1, 0, 0)), '2026-01-01')
})

console.log('\n[Year in review]')
const show = (id: number, o: Partial<WrappedShow> = {}): WrappedShow => ({
  id, title: `Show ${id}`, title_en: null, cover_url: null, genres: null, studio: null, duration: null,
  my_score: null, my_status: 'watching', started_at: null, finished_at: null, ...o,
})
const ev = (anime_id: number, day: string, episode = 1) => ({ anime_id, episode, day })
const rows = (events: WrappedRows['events'], shows: WrappedShow[]): WrappedRows => ({ years: [2026], events, shows })

test('episodes, hours (24 min default), busiest month / day, streak, binge', () => {
  const w = wrapped(rows(
    [ev(1, '2026-01-10', 1), ev(1, '2026-03-01', 2), ev(1, '2026-03-02', 3), ev(2, '2026-03-02', 1), ev(2, '2026-03-02', 2), ev(2, '2026-03-02', 3), ev(1, '2026-03-03', 4)],
    [show(1, { duration: 30 }), show(2)],
  ), 2026)
  assert.equal(w.episodes, 7)
  assert.equal(w.hours, 3.2) // 4×30 + 3×24 = 192 min
  assert.deepEqual(w.busiestMonth, { month: 2, count: 6 })
  assert.deepEqual(w.busiestDay, { day: '2026-03-02', count: 4 })
  assert.equal(w.longestStreak, 3)
  assert.deepEqual({ id: w.mostBinged?.show.id, day: w.mostBinged?.day, count: w.mostBinged?.count }, { id: 2, day: '2026-03-02', count: 3 })
  assert.equal(w.first?.show.id, 1); assert.equal(w.first?.day, '2026-01-10')
  assert.equal(w.last?.show.id, 1); assert.equal(w.last?.day, '2026-03-03')
})
test('one episode a day is not a binge', () => {
  assert.equal(wrapped(rows([ev(1, '2026-01-01'), ev(1, '2026-01-02', 2)], [show(1)]), 2026).mostBinged, null)
})
test('events from another year, or for an unknown show, are ignored', () => {
  const w = wrapped(rows([ev(1, '2025-12-31'), ev(1, '2027-01-01'), ev(9, '2026-05-05'), ev(1, '2026-05-06')], [show(1)]), 2026)
  assert.equal(w.episodes, 1)
  assert.equal(w.first?.day, '2026-05-06')
})
test('imported entries (no episode log): counted as completed, flagged, and give first / last show', () => {
  const w = wrapped(rows([], [
    show(1, { my_status: 'completed', started_at: '2026-02-01', finished_at: '2026-02-20', genres: '["Action","Drama"]', studio: 'MAPPA', my_score: 9 }),
    show(2, { my_status: 'completed', started_at: '2025-11-01', finished_at: '2026-06-05', genres: 'Action, Comedy', studio: 'MAPPA', my_score: 7 }),
    show(3, { my_status: 'completed', finished_at: '2025-06-05', genres: '["Horror"]', my_score: 10 }), // last year
    show(4, { my_status: 'dropped', finished_at: '2026-03-03' }), // has a date but was not completed
  ]), 2026)
  assert.equal(w.episodes, 0); assert.equal(w.hours, 0); assert.equal(w.busiestDay, null); assert.equal(w.longestStreak, 0)
  assert.deepEqual(w.completed.map(s => s.id), [1, 2])
  assert.equal(w.completedWithoutLog, 2)
  assert.deepEqual(w.topGenres, [{ name: 'Action', count: 2 }, { name: 'Comedy', count: 1 }, { name: 'Drama', count: 1 }])
  assert.deepEqual(w.topStudios, [{ name: 'MAPPA', count: 2 }])
  assert.deepEqual(w.topScored.map(s => s.id), [1, 2])
  assert.equal(w.first?.show.id, 1); assert.equal(w.first?.day, '2026-02-01')
  assert.equal(w.last?.show.id, 2); assert.equal(w.last?.day, '2026-06-05')
})
test('a completed show with logged episodes is not flagged as unlogged', () => {
  const w = wrapped(rows([ev(1, '2026-04-01')], [show(1, { my_status: 'completed', finished_at: '2026-04-01' })]), 2026)
  assert.equal(w.completedWithoutLog, 0)
})
test('placeholder / malformed dates never count', () => {
  const w = wrapped(rows([ev(1, 'garbage')], [show(1, { my_status: 'completed', started_at: '2026-00-00', finished_at: '2026-02-31' })]), 2026)
  assert.equal(w.completed.length, 0); assert.equal(w.first, null); assert.equal(w.episodes, 0)
})
test('empty year', () => {
  const w = wrapped(rows([], []), 2026)
  assert.equal(w.episodes, 0); assert.equal(w.first, null); assert.equal(w.busiestMonth, null); assert.deepEqual(w.topGenres, [])
})
test('parseGenres: JSON array, comma list, junk', () => {
  assert.deepEqual(parseGenres('["A","B"]'), ['A', 'B'])
  assert.deepEqual(parseGenres('A, B,'), ['A', 'B'])
  assert.deepEqual(parseGenres(null), [])
})

console.log('\n[Command palette]')
const lib = (id: number, o: { status?: string; progress?: number; last?: string; total?: number; airing?: string } = {}): AnimeWithEntry => ({
  id, title: `Show ${id}`, title_en: null, mal_id: null, airing_status: o.airing ?? 'FINISHED', episodes_total: o.total ?? 12,
  entry: { my_status: o.status ?? 'watching', progress: o.progress ?? 0, last_watched_at: o.last ?? null },
} as AnimeWithEntry)
test('empty query keeps every action, in order', () => {
  assert.deepEqual(filterActions(ACTIONS, ''), ACTIONS)
  assert.deepEqual(filterActions(ACTIONS, '   '), ACTIONS)
})
test('filters by case-insensitive substring of the label', () => {
  assert.deepEqual(filterActions(ACTIONS, 'SURPR').map(a => a.id), ['surprise'])
  assert.deepEqual(filterActions(ACTIONS, ' sync ').map(a => a.id), ['sync'])
  assert.deepEqual(filterActions(ACTIONS, 'backup').map(a => a.id), ['export'])
  assert.deepEqual(filterActions(ACTIONS, 'zzz'), [])
})
test('registry: every main page plus Stats, Year in review, Settings, Downloads; unique ids', () => {
  const ids = ACTIONS.map(a => a.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const to of [...NAV.map(n => n.to), '/stats', '/wrapped', '/settings', '/downloads']) assert.ok(ids.includes(`go:${to}`), to)
  for (const id of ['surprise', 'sync', 'export']) assert.ok(ids.includes(id), id)
  assert.deepEqual(filterActions(ACTIONS, 'go to').length, NAV.length + 4)
})
test('page actions navigate to their route', () => {
  const went: string[] = []
  ACTIONS.find(a => a.id === 'go:/wrapped')!.run({ navigate: to => went.push(to), library: [], toast: () => {} })
  assert.deepEqual(went, ['/wrapped'])
})
test('Surprise me opens a Plan to Watch show by local id, or says there is none', () => {
  const went: string[] = [], said: string[] = []
  const ctx = (library: AnimeWithEntry[]) => ({ navigate: (to: string) => went.push(to), library, toast: (m: string) => said.push(m) })
  const surprise = ACTIONS.find(a => a.id === 'surprise')!
  surprise.run(ctx([lib(1), lib(7, { status: 'plan_to_watch' })]))
  assert.deepEqual(went, ['/anime/7'])
  surprise.run(ctx([lib(1)]))
  assert.equal(went.length, 1); assert.equal(said.length, 1)
})
test('Continue watching: most recently watched first, next episode, capped, only shows with something to watch', () => {
  const acts = continueActions([
    lib(1, { progress: 3, last: '2026-11-01T10:00:00Z' }),
    lib(2, { progress: 5, last: '2026-12-01T10:00:00Z' }),
    lib(3, { progress: 12, last: '2026-12-03T10:00:00Z' }), // finished all 12
    lib(4, { status: 'on_hold', progress: 1, last: '2026-12-03T10:00:00Z' }),
    lib(5, { progress: 0, last: '2026-10-01T10:00:00Z' }),
    lib(6, { progress: 1, last: '2026-09-01T10:00:00Z' }),
  ], [], Date.parse('2026-12-04T00:00:00Z'))
  assert.deepEqual(acts.map(a => a.label), ['Continue watching Show 2 — Ep 6', 'Continue watching Show 1 — Ep 4', 'Continue watching Show 5 — Ep 1'])
  const went: string[] = []
  acts[0].run({ navigate: to => went.push(to), library: [], toast: () => {} })
  assert.ok(went[0].startsWith('/watch/2/6?'), went[0])
  assert.deepEqual(filterActions(acts, 'show 1').map(a => a.id), ['continue:1'])
})
test('Continue watching skips an airing show whose next episode is not out yet', () => {
  const now = Date.parse('2026-12-04T00:00:00Z')
  const schedule = [{ anime_id: 1, episode: 4, airing_at: '2026-12-06T00:00:00Z' }]
  assert.deepEqual(continueActions([lib(1, { progress: 3, airing: 'RELEASING' })], schedule, now), [])
})

console.log('\n[Update check]')
test('compareVersions: plain, v-prefix, multi-digit parts', () => {
  assert.ok(compareVersions('1.2.3', '1.2.3') === 0)
  assert.ok(compareVersions('v1.2.4', '1.2.3')! > 0)
  assert.ok(compareVersions('1.2.3', 'v1.3.0')! < 0)
  assert.ok(compareVersions('0.10.0', '0.9.9')! > 0) // numeric, not string, comparison
  assert.ok(compareVersions('2.0.0', '1.99.99')! > 0)
  assert.ok(compareVersions(' v1.0.0 ', '1.0.0+build.5') === 0) // build metadata is ignored
})
test('compareVersions: pre-releases sort before their release, and among themselves', () => {
  assert.ok(compareVersions('1.0.0-beta', '1.0.0')! < 0)
  assert.ok(compareVersions('1.0.0', '1.0.0-rc.1')! > 0)
  assert.ok(compareVersions('1.0.0-alpha', '1.0.0-beta')! < 0)
  assert.ok(compareVersions('1.0.0-beta.2', '1.0.0-beta.10')! < 0)
  assert.ok(compareVersions('1.0.0-beta', '1.0.0-beta.1')! < 0)
  assert.ok(compareVersions('1.0.0-1', '1.0.0-alpha')! < 0)
  assert.ok(compareVersions('1.0.1-beta', '1.0.0')! > 0)
})
test('compareVersions / isNewer: malformed input is never "newer"', () => {
  for (const bad of ['', 'latest', '1.2', '1.2.3.4', 'v', '1.2.x', '1.0.0-', '-1.0.0', '1..0', 'release-1.2.3', null, undefined, 123, {}]) {
    assert.equal(compareVersions(bad, '1.0.0'), null, String(bad))
    assert.equal(compareVersions('1.0.0', bad), null, String(bad))
    assert.equal(isNewer(bad, '0.0.1'), false, String(bad))
    assert.equal(isNewer('9.9.9', bad), false, String(bad))
  }
  assert.equal(isNewer('v0.2.0', '0.1.0'), true)
  assert.equal(isNewer('0.1.0', '0.1.0'), false)
  assert.equal(isNewer('0.1.0-beta', '0.1.0'), false)
  assert.equal(isNewer('0.0.9', '0.1.0'), false)
})
test('isAllowedDownloadUrl: only https github.com and *.githubusercontent.com', () => {
  for (const ok of [
    'https://github.com/kavishshanmugam/anime_tracker/releases/download/v1.0.0/Senpai.Setup.1.0.0.exe',
    'https://objects.githubusercontent.com/github-production-release-asset/1/abc?sig=x',
    'https://release-assets.githubusercontent.com/x', 'https://GITHUB.com/x',
  ]) assert.equal(isAllowedDownloadUrl(ok), true, ok)
  for (const bad of [
    'http://github.com/x', 'ftp://github.com/x', 'file:///C:/x.exe',
    'https://github.com.evil.com/x', 'https://evilgithubusercontent.com/x', 'https://githubusercontent.com.evil.com/x',
    'https://notgithub.com/x', 'https://api.github.com/x', 'https://gist.github.com/x', 'https://githubusercontent.com/x',
    'https://github.com@evil.com/x', 'https://evil.com/github.com', 'https://evil.com/?h=.githubusercontent.com', 'https://evil.com#.githubusercontent.com',
    'https://user:pw@github.com/x', 'https://github.com:8443/x', 'https://github.com./x', 'https://x.githubusercontent.com./x',
    '//github.com/x', 'github.com/x', '', null, undefined, 5,
  ]) assert.equal(isAllowedDownloadUrl(bad), false, String(bad))
  // A backslash is a path separator to the URL parser fetch itself uses, so this really is github.com (path "/@evil.com/x").
  assert.equal(new URL('https://github.com\\@evil.com/x').hostname, 'github.com')
  assert.equal(isAllowedDownloadUrl('https://github.com\\@evil.com/x'), true)
  assert.equal(pickInstaller([{ name: 'a.exe', size: 1, browser_download_url: 'https://github.com\\@evil.com/x' }])!.url, 'https://github.com/@evil.com/x')
})
test('safeAssetName: .exe only, no paths, no odd characters, no device names', () => {
  assert.equal(safeAssetName('Senpai.Setup.1.2.0.exe'), 'Senpai.Setup.1.2.0.exe')
  assert.equal(safeAssetName('Senpai Setup 1.2.0.EXE'), 'Senpai Setup 1.2.0.EXE')
  assert.equal(safeAssetName('..\\..\\Start Menu\\evil.exe'), 'evil.exe')
  assert.equal(safeAssetName('../../evil.exe'), 'evil.exe')
  assert.equal(safeAssetName('C:\\Windows\\x.exe'), 'x.exe')
  assert.equal(safeAssetName('a<b>|"c*?.exe'), 'a_b___c__.exe')
  assert.equal(safeAssetName('sén pai\u202Egnp.exe'), 's_n pai_gnp.exe')
  assert.equal(safeAssetName('...hidden.exe'), 'hidden.exe')
  assert.equal(safeAssetName('x'.repeat(200) + '.exe')!.length, 120)
  for (const bad of ['Senpai.zip', 'setup.exe.txt', 'setup.exe ', 'setup.exe.', '.exe', '..exe', 'exe', '', 'x.exe:stream', 'a.exe/', 'CON.exe', 'nul.exe', 'com1.exe', 'LPT9.setup.exe', 'x'.repeat(300) + '.exe', null, undefined, 7])
    assert.equal(safeAssetName(bad), null, String(bad))
})
test('pickInstaller: first usable .exe; bad host, size or name is skipped', () => {
  const url = 'https://github.com/o/r/releases/download/v1/Senpai.Setup.exe'
  const sha = 'a'.repeat(64)
  assert.deepEqual(pickInstaller([
    { name: 'latest.yml', browser_download_url: url, size: 10 },
    { name: 'Senpai.Setup.exe', browser_download_url: 'https://evil.com/Senpai.Setup.exe', size: 10 },
    { name: 'Senpai.Setup.exe', browser_download_url: url, size: 400 * 1024 * 1024 }, // over the 300 MB cap
    { name: 'Senpai.Setup.exe', browser_download_url: url, size: 0 },
    { name: 'Senpai.Setup.exe', browser_download_url: url, size: 1234, digest: `sha256:${sha.toUpperCase()}` },
  ]), { name: 'Senpai.Setup.exe', url, size: 1234, sha256: sha })
  // No digest → size-only verification; a digest we cannot read → the asset is not usable at all.
  assert.equal(pickInstaller([{ name: 'a.exe', browser_download_url: url, size: 5 }])!.sha256, null)
  assert.equal(pickInstaller([{ name: 'a.exe', browser_download_url: url, size: 5, digest: null }])!.sha256, null)
  for (const digest of ['md5:abc', 'sha256:abc', `sha256:${sha}00`, `sha512:${sha}`, sha, '', 0, {}])
    assert.equal(pickInstaller([{ name: 'a.exe', browser_download_url: url, size: 5, digest }]), null, String(digest))
  for (const none of [[], null, undefined, 'x', [null], [{}], [{ name: 'a.exe' }]]) assert.equal(pickInstaller(none), null)
})
test('parseDigest: sha256:<64 hex> only, lower-cased', () => {
  const hex = '0123456789abcdef'.repeat(4)
  assert.equal(parseDigest(`sha256:${hex}`), hex)
  assert.equal(parseDigest(`sha256:${hex.toUpperCase()}`), hex)
  for (const bad of [hex, `sha256:${hex.slice(1)}`, `sha256:${hex}0`, `sha256:${hex.slice(1)}g`, `SHA256:${hex}`, ` sha256:${hex}`, `sha256:${hex}\n`, `sha1:${hex}`, 'sha256:', '', null, undefined, 5, {}])
    assert.equal(parseDigest(bad), null, String(bad))
})
test('isUpdateTempDir: only the exact mkdtemp shape', () => {
  for (const ok of ['senpai-update-AbC123', 'senpai-update-000000']) assert.equal(isUpdateTempDir(ok), true, ok)
  for (const bad of ['senpai-update-', 'senpai-update-abc', 'senpai-update-abc1234', 'senpai-update-abc12!', 'senpai-update-ab/123', 'senpai-update-..\\x1',
    'xsenpai-update-AbC123', 'senpai-updates-AbC123', 'Senpai-update-AbC123', 'senpai-test-AbC123', 'senpai-update-AbC123.bak', '', null, undefined])
    assert.equal(isUpdateTempDir(bad), false, String(bad))
})
test('removeOldDownloads: deletes matching folders only, directly inside the temp folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-test-'))
  const old = fs.mkdtempSync(path.join(root, 'senpai-update-'))
  fs.writeFileSync(path.join(old, 'Setup.exe'), 'x')
  fs.mkdirSync(path.join(root, 'senpai-update-keepme-not-ours'))
  fs.mkdirSync(path.join(root, 'other', 'senpai-update-AbC123'), { recursive: true }) // nested: not ours to touch
  fs.writeFileSync(path.join(root, 'senpai-update-file01'), 'a file, not a folder')
  removeOldDownloads(root)
  assert.deepEqual(fs.readdirSync(root).sort(), ['other', 'senpai-update-file01', 'senpai-update-keepme-not-ours'])
  assert.ok(fs.existsSync(path.join(root, 'other', 'senpai-update-AbC123')))
  removeOldDownloads(path.join(root, 'does-not-exist')) // no throw
  fs.rmSync(root, { recursive: true, force: true })
})
test('fileMatches: size and SHA-256 of the file as it is on disk now', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-test-'))
  const file = path.join(root, 'Setup.exe'), data = Buffer.from('installer bytes')
  const sha256 = crypto.createHash('sha256').update(data).digest('hex')
  fs.writeFileSync(file, data)
  assert.equal(fileMatches(file, { size: data.length, sha256 }), true)
  assert.equal(fileMatches(file, { size: data.length, sha256: null }), true)
  assert.equal(fileMatches(file, { size: data.length + 1, sha256 }), false)
  fs.writeFileSync(file, Buffer.from('installer bytez')) // same size, different content
  assert.equal(fileMatches(file, { size: data.length, sha256 }), false)
  assert.equal(fileMatches(path.join(root, 'gone.exe'), { size: data.length, sha256 }), false)
  fs.rmSync(root, { recursive: true, force: true })
})

console.log('\n[Local days]')
test('parseDay is local midnight of that day; round-trips with dayKey', () => {
  const d = parseDay('2026-03-01')
  assert.deepEqual([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()], [2026, 2, 1, 0])
  assert.equal(d.getDay(), 0) // 1 March 2026 is a Sunday, in every time zone
  for (const day of ['2026-01-01', '2026-12-31', '2028-02-29']) assert.equal(dayKey(parseDay(day)), day)
})
test('start / finish dates written by the player are the local day', () => {
  const lateEvening = new Date(2026, 11, 31, 23, 30), earlyMorning = new Date(2027, 0, 1, 0, 30) // local times
  const entry = { my_status: 'watching' as const, progress: 11, started_at: null, finished_at: null }
  const a = progressAfterWatching({ entry, episode: 12, episodesTotal: 12, now: lateEvening })!
  assert.equal(a.finished_at, '2026-12-31'); assert.equal(a.started_at, '2026-12-31')
  const b = progressAfterWatching({ entry, episode: 12, episodesTotal: 12, now: earlyMorning })!
  assert.equal(b.finished_at, '2027-01-01')
})

console.log('\n[Palette keys]')
test('moveIndex: clamps to the list, and stays 0 when the list is empty', () => {
  assert.equal(moveIndex(0, 1, 3), 1); assert.equal(moveIndex(2, 1, 3), 2); assert.equal(moveIndex(0, -1, 3), 0); assert.equal(moveIndex(2, -1, 3), 1)
  assert.equal(moveIndex(0, 1, 0), 0); assert.equal(moveIndex(0, -1, 0), 0) // was -1 → Enter ran "undefined"
  assert.equal(moveIndex(5, 1, 2), 1) // list shrank under the selection
})

console.log('\n[Renamed to Home Media: user data copied once]')
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'home-media-userdata-test-'))
  const oldDir = path.join(root, 'senpai'), newDir = path.join(root, 'Home Media'), quiet = () => {}
  const seedOld = () => {
    fs.rmSync(oldDir, { recursive: true, force: true }); fs.rmSync(newDir, { recursive: true, force: true })
    fs.mkdirSync(path.join(oldDir, 'backups'), { recursive: true })
    fs.writeFileSync(path.join(oldDir, 'senpai.db'), 'DB'); fs.writeFileSync(path.join(oldDir, 'Local State'), '{"os_crypt":{}}')
    fs.writeFileSync(path.join(oldDir, 'backups', 'senpai-1.db'), 'B1'); fs.writeFileSync(path.join(oldDir, 'lockfile'), '')
  }
  test('old folder, no new one: everything is copied (not the lock file), the old folder stays as it was', () => {
    seedOld()
    assert.equal(pickUserData(oldDir, newDir, fs, quiet), newDir)
    assert.equal(fs.readFileSync(path.join(newDir, 'senpai.db'), 'utf8'), 'DB')
    assert.equal(fs.readFileSync(path.join(newDir, 'Local State'), 'utf8'), '{"os_crypt":{}}') // the key to the saved API keys
    assert.equal(fs.readFileSync(path.join(newDir, 'backups', 'senpai-1.db'), 'utf8'), 'B1')
    assert.equal(fs.existsSync(path.join(newDir, 'lockfile')), false)
    assert.deepEqual(fs.readdirSync(oldDir).sort(), ['Local State', 'backups', 'lockfile', 'senpai.db'])
    assert.equal(fs.existsSync(`${newDir}.copying`), false)
  })
  test('the new folder exists: never copied over (later changes in Senpai do not overwrite it)', () => {
    fs.writeFileSync(path.join(newDir, 'senpai.db'), 'NEWER'); fs.writeFileSync(path.join(oldDir, 'senpai.db'), 'OLD')
    let copies = 0
    assert.equal(pickUserData(oldDir, newDir, { ...fs, cpSync: () => { copies++ } } as any, quiet), newDir)
    assert.equal(copies, 0)
    assert.equal(fs.readFileSync(path.join(newDir, 'senpai.db'), 'utf8'), 'NEWER')
  })
  test('no old folder (a new user): the new folder, nothing copied', () => {
    fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root)
    assert.equal(pickUserData(oldDir, newDir, fs, quiet), newDir)
    assert.equal(fs.existsSync(newDir), false) // Electron creates it on first use
  })
  test('a copy cut short: no new folder, the old one is used in place this time, the next start copies again', () => {
    seedOld()
    const failing = { ...fs, cpSync: (from: string, to: string) => { fs.mkdirSync(to); fs.writeFileSync(path.join(to, 'half'), ''); throw new Error('EBUSY: file in use') } }
    const said: string[] = []
    assert.equal(pickUserData(oldDir, newDir, failing as any, m => said.push(m)), oldDir)
    assert.equal(fs.existsSync(newDir), false)
    assert.equal(fs.existsSync(`${newDir}.copying`), false)
    assert.match(said[0], /could not copy.*EBUSY/)
    // A leftover from a crash during the copy is replaced, not merged into.
    fs.mkdirSync(`${newDir}.copying`); fs.writeFileSync(path.join(`${newDir}.copying`, 'stale'), '')
    assert.equal(pickUserData(oldDir, newDir, fs, quiet), newDir)
    assert.equal(fs.existsSync(path.join(newDir, 'stale')), false)
    assert.equal(fs.readFileSync(path.join(newDir, 'senpai.db'), 'utf8'), 'DB')
  })
  test('the rename into place fails: the old folder is used, nothing half-made is left', () => {
    seedOld()
    assert.equal(pickUserData(oldDir, newDir, { ...fs, renameSync: () => { throw new Error('EPERM') } } as any, quiet), oldDir)
    assert.equal(fs.existsSync(newDir), false)
    assert.equal(fs.existsSync(`${newDir}.copying`), false)
  })
  fs.rmSync(root, { recursive: true, force: true })
}

async function downloadTests() {
  const atest = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-test-'))
  const body = Buffer.from('MZ fake installer bytes')
  const sha256 = crypto.createHash('sha256').update(body).digest('hex')
  const start = 'https://github.com/o/r/releases/download/v1/Setup.exe'
  const cdn = 'https://release-assets.githubusercontent.com/asset/1?sig=abc'
  const asset = (o: Partial<Installer> = {}): Installer => ({ name: 'Setup.exe', url: start, size: body.length, sha256, ...o })
  const realFetch = globalThis.fetch
  let asked: string[] = []
  const serve = (routes: Record<string, (init?: any) => Response>) => {
    asked = []
    globalThis.fetch = (async (url: any, init: any) => {
      asked.push(String(url))
      assert.equal(init?.redirect, 'manual') // redirects must never be followed automatically
      const r = routes[String(url)]
      if (!r) throw new Error(`unexpected request to ${url}`)
      return r(init)
    }) as typeof fetch
  }
  const redirect = (location: string) => () => new Response(null, { status: 302, headers: { location } })
  const file = (b: Buffer = body) => () => new Response(b, { status: 200 })
  const leftovers = () => fs.readdirSync(root).length

  await atest('download: follows a GitHub redirect, writes the file into a fresh folder, reports progress', async () => {
    serve({ [start]: redirect(cdn), [cdn]: file() })
    const seen: number[] = []
    const out = await download(asset(), root, (received, total) => { seen.push(received); assert.equal(total, body.length) })
    assert.deepEqual(asked, [start, cdn])
    assert.deepEqual(fs.readFileSync(out), body)
    assert.equal(path.basename(out), 'Setup.exe')
    assert.notEqual(path.dirname(out), root); assert.equal(path.dirname(path.dirname(out)), root)
    assert.ok(seen.length >= 1)
    fs.rmSync(path.dirname(out), { recursive: true })
  })
  await atest('download: relative redirects are resolved against the current hop', async () => {
    serve({ [start]: redirect('/o/r/other'), 'https://github.com/o/r/other': file() })
    fs.rmSync(path.dirname(await download(asset(), root)), { recursive: true })
  })
  for (const evil of ['https://github.com.evil.com/Setup.exe', 'https://evilgithubusercontent.com/Setup.exe', 'http://github.com/o/r/Setup.exe']) {
    await atest(`download: refuses a redirect to ${evil} without requesting it`, async () => {
      serve({ [start]: redirect(evil), [evil]: file() })
      await assert.rejects(download(asset(), root), /not GitHub/)
      assert.deepEqual(asked, [start])
      assert.equal(leftovers(), 0)
    })
  }
  await atest('download: refuses a first URL that is not GitHub', async () => {
    serve({})
    await assert.rejects(download(asset({ url: 'https://evil.com/Setup.exe' }), root), /not GitHub/)
    assert.deepEqual(asked, [])
  })
  await atest('download: gives up on a redirect loop', async () => {
    serve({ [start]: redirect(start) })
    await assert.rejects(download(asset(), root), /Too many redirects/)
    assert.ok(asked.length <= 6)
  })
  await atest('download: wrong size, wrong checksum and HTTP errors fail and leave nothing behind', async () => {
    serve({ [start]: file(Buffer.concat([body, body])) })
    await assert.rejects(download(asset(), root), /larger|size/)
    serve({ [start]: file(body.subarray(0, 5)) })
    await assert.rejects(download(asset(), root), /incomplete|size/)
    serve({ [start]: file(Buffer.from(body.toString().replace('fake', 'evil'))) })
    await assert.rejects(download(asset(), root), /checksum/)
    serve({ [start]: () => new Response('nope', { status: 404 }) })
    await assert.rejects(download(asset(), root), /HTTP 404/)
    assert.equal(leftovers(), 0)
  })
  await atest('download: no published checksum → size check only', async () => {
    serve({ [start]: file() })
    fs.rmSync(path.dirname(await download(asset({ sha256: null }), root)), { recursive: true })
  })
  await atest('download: cancelling (app quitting) stops it and deletes the partial file straight away', async () => {
    const cancel = new AbortController()
    // Sends 4 bytes, then nothing; like a real response body, it fails when the request is aborted.
    serve({ [start]: (init: any) => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(body.subarray(0, 4)); init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))) },
    }), { status: 200 }) })
    const running = download(asset(), root, () => {}, cancel.signal)
    running.catch(() => {})
    for (let i = 0; i < 100 && leftovers() === 0; i++) await new Promise(r => setTimeout(r, 10)) // wait for the folder to appear
    assert.equal(leftovers(), 1)
    cancel.abort()
    assert.equal(leftovers(), 0) // synchronously, before the promise settles
    await assert.rejects(running, /cancelled/)
  })
  await atest('download: already cancelled → nothing is requested', async () => {
    serve({ [start]: file() })
    const cancel = new AbortController(); cancel.abort()
    await assert.rejects(download(asset(), root, () => {}, cancel.signal), /cancelled/)
    assert.deepEqual(asked, [])
  })
  globalThis.fetch = realFetch
  fs.rmSync(root, { recursive: true, force: true })
}

downloadTests().then(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

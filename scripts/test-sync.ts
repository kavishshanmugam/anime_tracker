// Tests for two-way sync: validation of what the sites send, and the merge plan. Run: npm run test:sync
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  fromAniList, fromMal, normalise, mergePlan, summarise, parseLocalTime, parseIsoTime, toAniListStatus, isRewatching, fuzzy, idsToFill, placeAddition, toLocalTime,
  AL_STATUS, MAL_STATUS, SKEW_MS, type LocalEntry, type RemoteEntry,
} from '../electron/sync-merge'
import { applySync, findAnimeIds, getSyncEntries, initDatabase, onEntryChanged, registerAllHandlers } from '../electron/database'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}

const T = Date.UTC(2026, 11, 1, 12, 0, 0) // local rows below were last changed at this moment
const HOUR = 3_600_000
const local = (o: Partial<LocalEntry> = {}): LocalEntry => ({
  anime_id: 1, title: 'Show', anilist_id: 100, mal_id: 200, my_status: 'watching', progress: 5, my_score: 8,
  started_at: '2026-11-01', finished_at: null, rewatch_count: 0, updated_at: '2026-12-01 12:00:00', ...o,
})
const remote = (o: Partial<RemoteEntry> = {}): RemoteEntry => ({
  anilistId: 100, malId: 200, title: 'Show', status: 'watching', progress: 5, score: 8,
  started_at: '2026-11-01', finished_at: null, rewatch: 0, updatedAt: T, ...o,
})
const al = (o: any = {}) => ({
  mediaId: 100, status: 'CURRENT', progress: 5, score: 8, repeat: 0, startedAt: { year: 2026, month: 11, day: 1 },
  completedAt: { year: null, month: null, day: null }, updatedAt: T / 1000, media: { idMal: 200, title: { romaji: 'Shou', english: 'Show' } }, ...o,
})
const mal = (ls: any = {}, node: any = {}) => ({
  node: { id: 200, title: 'Show', ...node },
  list_status: { status: 'watching', score: 8, num_episodes_watched: 5, is_rewatching: false, num_times_rewatched: 0, start_date: '2026-11-01', updated_at: '2026-12-01T12:00:00+00:00', ...ls },
})

console.log('\n[Timestamps]')
test('SQLite datetime (no zone) is read as UTC', () => assert.equal(parseLocalTime('2026-12-01 12:00:00'), T))
test('ISO with Z / offset is taken as written', () => {
  assert.equal(parseLocalTime('2026-12-01T12:00:00.000Z'), T)
  assert.equal(parseLocalTime('2026-12-01T23:00:00+11:00'), T)
  assert.equal(parseIsoTime('2026-12-01T12:00:00+00:00'), T)
  assert.equal(parseIsoTime('2026-12-01T07:00:00-05:00'), T)
})
test('unusable times → null', () => {
  for (const v of ['', 'yesterday', '2026-13-01 00:00:00', '2026-02-30 00:00:00', '2026-12-01 25:00:00', '2026-12-01', null, undefined, 12345])
    assert.equal(parseLocalTime(v), null, String(v))
  for (const v of ['2026-12-01T12:00:00', '2026-12-01 12:00:00', '2026-12-01T12:00:00+0000', 1764590400]) assert.equal(parseIsoTime(v), null, String(v))
})
test('AniList updatedAt is seconds; MAL updated_at is ISO; both end up as the same ms', () => {
  assert.equal(fromAniList(al())!.updatedAt, T)
  assert.equal(fromMal(mal())!.updatedAt, T)
  assert.equal(fromMal(mal({ updated_at: '2026-12-01T21:00:00+09:00' }))!.updatedAt, T)
  assert.equal(fromAniList(al({ updatedAt: 0 }))!.updatedAt, null)
})

console.log('\n[Status + date mapping, site → Senpai]')
test('AniList statuses', () => {
  const want = { CURRENT: 'watching', REPEATING: 'watching', PAUSED: 'on_hold', PLANNING: 'plan_to_watch', COMPLETED: 'completed', DROPPED: 'dropped' }
  for (const [s, mine] of Object.entries(want)) assert.equal(fromAniList(al({ status: s }))!.status, mine, s)
})
test('AniList REPEATING counts as at least one rewatch', () => {
  assert.equal(fromAniList(al({ status: 'REPEATING', repeat: 0 }))!.rewatch, 1)
  assert.equal(fromAniList(al({ status: 'REPEATING', repeat: 3 }))!.rewatch, 3)
  assert.equal(fromAniList(al({ status: 'COMPLETED', repeat: 2 }))!.rewatch, 2)
})
test('MAL statuses, and is_rewatching', () => {
  for (const s of ['watching', 'completed', 'on_hold', 'dropped', 'plan_to_watch']) assert.equal(fromMal(mal({ status: s }))!.status, s)
  assert.equal(fromMal(mal({ is_rewatching: true }))!.rewatch, 1)
  assert.equal(fromMal(mal({ status: 'completed', num_times_rewatched: 2 }))!.rewatch, 2)
})
test('dates: whole days kept, partial or missing → not set', () => {
  const a = fromAniList(al({ completedAt: { year: 2026, month: 12, day: 3 } }))!
  assert.equal(a.started_at, '2026-11-01'); assert.equal(a.finished_at, '2026-12-03')
  assert.equal(fromAniList(al({ startedAt: { year: 2026, month: 11, day: null } }))!.started_at, null)
  assert.equal(fromAniList(al({ startedAt: null }))!.started_at, null)
  const m = fromMal(mal({ finish_date: '2026-12-03' }))!
  assert.equal(m.started_at, '2026-11-01'); assert.equal(m.finished_at, '2026-12-03')
  assert.equal(fromMal(mal({ start_date: '2026-11' }))!.started_at, null)
  assert.equal(fromMal(mal({ start_date: undefined }))!.started_at, null)
})
test('titles: English first, trimmed to a sane length, never empty', () => {
  assert.equal(fromAniList(al())!.title, 'Show')
  assert.equal(fromAniList(al({ media: { idMal: null, title: { romaji: 'Shou', english: null } } }))!.title, 'Shou')
  assert.equal(fromAniList(al({ media: null }))!.title, 'AniList #100')
  assert.equal(fromMal(mal({}, { title: 'x'.repeat(5000) }))!.title.length, 300)
})
test('AniList score on another scale is rounded to whole points', () => assert.equal(fromAniList(al({ score: 8.5 }))!.score, 9))

console.log('\n[Status + date mapping, Senpai → site]')
test('AniList', () => {
  assert.deepEqual(AL_STATUS, { watching: 'CURRENT', completed: 'COMPLETED', plan_to_watch: 'PLANNING', on_hold: 'PAUSED', dropped: 'DROPPED' })
  assert.equal(toAniListStatus({ my_status: 'watching', rewatch_count: 0 }), 'CURRENT')
  assert.equal(toAniListStatus({ my_status: 'watching', rewatch_count: 2 }), 'REPEATING')
  assert.equal(toAniListStatus({ my_status: 'completed', rewatch_count: 2 }), 'COMPLETED')
  assert.equal(toAniListStatus({ my_status: 'nonsense' }), 'PLANNING')
  assert.deepEqual(fuzzy('2026-12-03'), { year: 2026, month: 12, day: 3 })
  assert.equal(fuzzy(null), null)
})
test('MAL', () => {
  for (const s of ['watching', 'completed', 'on_hold', 'dropped', 'plan_to_watch']) assert.equal(MAL_STATUS[s], s)
  assert.equal(isRewatching({ my_status: 'watching', rewatch_count: 1 }), true)
  assert.equal(isRewatching({ my_status: 'completed', rewatch_count: 1 }), false)
})
test('round trip: what Senpai pushes reads back as the same values', () => {
  const e = { my_status: 'watching', rewatch_count: 1 }
  assert.equal(fromAniList(al({ status: toAniListStatus(e), repeat: 1 }))!.rewatch, 1)
  assert.equal(fromMal(mal({ is_rewatching: isRewatching(e), num_times_rewatched: 1 }))!.rewatch, 1)
})

console.log('\n[Malformed remote values are rejected]')
test('AniList', () => {
  const bad: any[] = [null, 'x', 42, {}, al({ mediaId: 0 }), al({ mediaId: '100' }), al({ mediaId: 1.5 }), al({ mediaId: 2 ** 31 }), al({ status: 'WATCHING' }), al({ status: null }),
    al({ progress: -1 }), al({ progress: 1e9 }), al({ progress: '5' }), al({ score: 11 }), al({ score: -1 }), al({ score: NaN }), al({ score: '8' }),
    al({ repeat: -1 }), al({ repeat: 1.5 }), al({ startedAt: '2026-11-01' }), al({ startedAt: { year: 2026, month: 13, day: 1 } }), al({ completedAt: { year: 2026, month: 2, day: 30 } }),
    al({ startedAt: { year: '2026', month: 1, day: 1 } }), al({ updatedAt: -5 }), al({ updatedAt: 'now' }), al({ updatedAt: 1e15 }), al({ media: { idMal: 'x', title: {} } }), al({ media: { idMal: -3, title: {} } })]
  for (const b of bad) assert.equal(fromAniList(b), null, JSON.stringify(b))
})
test('MAL', () => {
  const bad: any[] = [null, {}, { node: { id: 200 } }, mal({}, { id: 0 }), mal({}, { id: '200' }), mal({ status: 'rewatching' }), mal({ status: 5 }), mal({ score: 11 }), mal({ score: 7.5 }),
    mal({ num_episodes_watched: -1 }), mal({ num_episodes_watched: '5' }), mal({ is_rewatching: 'yes' }), mal({ num_times_rewatched: -1 }),
    mal({ start_date: '2026-13-01' }), mal({ start_date: '01/11/2026' }), mal({ finish_date: 20261203 }), mal({ updated_at: 'yesterday' }), mal({ updated_at: '2026-12-01 12:00:00' })]
  for (const b of bad) assert.equal(fromMal(b), null, JSON.stringify(b))
})
test('normalise keeps the good entries and counts the bad ones; a non-list gives nothing', () => {
  const r = normalise('anilist', [al(), al({ status: 'NOPE' }), null, al({ mediaId: 101 })])
  assert.equal(r.entries.length, 2); assert.equal(r.rejected, 2)
  assert.deepEqual(normalise('mal', { data: [] }), { entries: [], rejected: 0 })
  assert.equal(normalise('mal', [mal(), mal({ score: 99 })]).rejected, 1)
})
test('odd local rows cannot poison the comparison', () => {
  const p = mergePlan('anilist', [local({ my_status: 'weird', progress: null, my_score: null, rewatch_count: null, started_at: 'soon' })],
    [remote({ status: 'plan_to_watch', progress: 0, score: 0, started_at: null })])
  assert.equal(p.unchanged, 1)
})

console.log('\n[Merge]')
test('equal → unchanged, nothing planned', () => {
  const p = mergePlan('anilist', [local()], [remote()])
  assert.deepEqual([p.unchanged, p.toApplyLocally.length, p.toPush.length, p.newLocal.length, p.notes.length], [1, 0, 0, 0, 0])
})
test('equal values stay unchanged whatever the timestamps say', () => {
  assert.equal(mergePlan('anilist', [local({ updated_at: null })], [remote({ updatedAt: null })]).unchanged, 1)
  assert.equal(mergePlan('anilist', [local()], [remote({ updatedAt: T + 99 * HOUR })]).unchanged, 1)
})
test('newer remote wins: written here, nothing sent', () => {
  const p = mergePlan('anilist', [local()], [remote({ status: 'completed', progress: 12, finished_at: '2026-12-02', updatedAt: T + HOUR })])
  assert.equal(p.toPush.length, 0)
  assert.deepEqual(p.toApplyLocally[0].patch, { my_status: 'completed', progress: 12, finished_at: '2026-12-02' })
  assert.deepEqual(p.toApplyLocally[0].changes.find(c => c.field === 'progress'), { field: 'progress', from: '5', to: '12' })
})
test('newer local wins: sent to the site, nothing written here', () => {
  const p = mergePlan('anilist', [local({ progress: 9 })], [remote({ updatedAt: T - HOUR })])
  assert.equal(p.toApplyLocally.length, 0)
  assert.deepEqual(p.toPush, [{ anime_id: 1, title: 'Show', changes: [{ field: 'progress', from: '5', to: '9' }] }])
})
test('a remote score of 0 never erases a local score (even when the remote is newer)', () => {
  const p = mergePlan('anilist', [local()], [remote({ score: 0, progress: 6, updatedAt: T + HOUR })])
  assert.deepEqual(p.toApplyLocally[0].patch, { progress: 6 })
  assert.deepEqual(p.toPush[0].changes, [{ field: 'score', from: '—', to: '8' }])
})
test('a local score of 0 never erases a remote score (even when local is newer): it is filled in here', () => {
  const p = mergePlan('anilist', [local({ my_score: null, progress: 7 })], [remote({ score: 9, updatedAt: T - HOUR })])
  assert.deepEqual(p.toApplyLocally[0].patch, { my_score: 9 })
  assert.deepEqual(p.toPush[0].changes, [{ field: 'progress', from: '5', to: '7' }])
})
test('two different real scores: the newer side wins', () => {
  assert.deepEqual(mergePlan('anilist', [local()], [remote({ score: 6, updatedAt: T + HOUR })]).toApplyLocally[0].patch, { my_score: 6 })
  assert.equal(mergePlan('anilist', [local()], [remote({ score: 6, updatedAt: T - HOUR })]).toApplyLocally.length, 0)
})
test('missing dates and rewatch counts are filled in, never blanked', () => {
  const p = mergePlan('anilist', [local({ rewatch_count: 2, my_status: 'completed' })], [remote({ status: 'completed', started_at: null, rewatch: 0, updatedAt: T + HOUR })])
  assert.equal(p.toApplyLocally.length, 0)
  assert.deepEqual(p.toPush[0].changes.map(c => c.field), ['started_at', 'rewatch'])
})
test('progress-down guard: within the clock-skew margin the higher progress is kept, with a note', () => {
  const up = mergePlan('anilist', [local({ progress: 10 })], [remote({ progress: 4, updatedAt: T + SKEW_MS })])
  assert.equal(up.toApplyLocally.length, 0); assert.equal(up.toPush[0].changes[0].to, '10'); assert.equal(up.notes.length, 1)
  const other = mergePlan('anilist', [local({ progress: 4 })], [remote({ progress: 10, updatedAt: T - 1000 })])
  assert.deepEqual(other.toApplyLocally[0].patch, { progress: 10 }); assert.equal(other.toPush.length, 0); assert.equal(other.notes.length, 1)
})
test('progress goes down only when the remote is clearly newer — and says so', () => {
  const p = mergePlan('anilist', [local({ progress: 10 })], [remote({ progress: 4, updatedAt: T + SKEW_MS + 1000 })])
  assert.deepEqual(p.toApplyLocally[0].patch, { progress: 4 })
  assert.match(p.notes[0], /progress goes down here \(10 → 4\)/)
})
for (const service of ['anilist', 'mal'] as const) {
  const site = service === 'anilist' ? 'AniList' : 'MyAnimeList'
  test(`${site} is never sent lower progress: its higher progress is taken here even when the copy here is newer`, () => {
    const p = mergePlan(service, [local({ progress: 8 })], [remote({ progress: 12, updatedAt: T - 30 * 24 * HOUR })])
    assert.equal(p.toPush.length, 0); assert.deepEqual(p.toApplyLocally[0].patch, { progress: 12 })
    assert.equal(p.siteAhead, 1); assert.equal(summarise(p).siteAhead, 1)
    assert.match(p.notes[0], new RegExp(`^1 show: ${site} was ahead`))
  })
  test(`${site} is never moved away from Completed by an older-looking list here`, () => {
    const p = mergePlan(service, [local({ progress: 8 })], [remote({ status: 'completed', progress: 12, finished_at: '2026-10-10', updatedAt: T - 30 * 24 * HOUR })])
    assert.equal(p.toPush.length, 0); assert.equal(p.siteAhead, 1)
    assert.deepEqual(p.toApplyLocally[0].patch, { my_status: 'completed', progress: 12, finished_at: '2026-10-10' })
    // same progress, only the status differs
    const q = mergePlan(service, [local({ my_status: 'on_hold', progress: 12 })], [remote({ status: 'completed', progress: 12, updatedAt: T - HOUR })])
    assert.deepEqual(q.toApplyLocally[0].patch, { my_status: 'completed' }); assert.equal(q.toPush.length, 0)
  })
  test(`${site}: the rest of a newer local row is still sent (score), just not the lower progress`, () => {
    const p = mergePlan(service, [local({ progress: 8, my_score: 9 })], [remote({ progress: 12, score: 6, updatedAt: T - HOUR })])
    assert.deepEqual(p.toApplyLocally[0].patch, { progress: 12 })
    assert.deepEqual(p.toPush[0].changes, [{ field: 'score', from: '6', to: '9' }])
    assert.equal(p.toApplyLocally[0].stamp, null)
  })
  test(`${site}: higher progress here and a newer copy here is an ordinary push, not "site ahead"`, () => {
    const p = mergePlan(service, [local({ progress: 9 })], [remote({ updatedAt: T - HOUR })])
    assert.equal(p.siteAhead, 0); assert.equal(p.toPush.length, 1)
  })
}
test('MAL rewatching is read the same whether MAL reports it as watching or as completed + is_rewatching', () => {
  for (const status of ['watching', 'completed']) {
    const e = fromMal(mal({ status, is_rewatching: true, num_episodes_watched: 3, num_times_rewatched: 0 }))!
    assert.deepEqual([e.status, e.rewatch, e.progress], ['watching', 1, 3], status)
    // …so a show being rewatched here (Watching, 1 rewatch, ep 3) matches it and nothing is planned
    const p = mergePlan('mal', [local({ progress: 3, rewatch_count: 1 })], [{ ...e, score: 8, started_at: '2026-11-01' }])
    assert.equal(p.unchanged, 1, status)
  }
  assert.equal(fromMal(mal({ status: 'completed', is_rewatching: false, num_times_rewatched: 2 }))!.status, 'completed')
})
test('toLocalTime writes what parseLocalTime reads', () => {
  assert.equal(toLocalTime(T), '2026-12-01 12:00:00'); assert.equal(parseLocalTime(toLocalTime(T + 999)), T)
})
test('no usable timestamp on either side: left alone, noted', () => {
  for (const [l, r] of [[local({ updated_at: 'garbage' }), remote({ progress: 9 })], [local(), remote({ progress: 9, updatedAt: null })]] as const) {
    const p = mergePlan('anilist', [l], [r])
    assert.deepEqual([p.toApplyLocally.length, p.toPush.length, p.unchanged], [0, 0, 0])
    assert.match(p.notes[0], /no usable "last changed" time/)
  }
})
test('remote-only entry is proposed as an addition', () => {
  const p = mergePlan('anilist', [local()], [remote(), remote({ anilistId: 101, malId: 201, title: 'Other' })])
  assert.deepEqual(p.newLocal.map(r => r.title), ['Other']); assert.equal(p.unchanged, 1)
})
test('missing remotely never deletes or changes anything here', () => {
  const p = mergePlan('anilist', [local(), local({ anime_id: 2, anilist_id: 101, mal_id: 201, title: 'Only here' })], [remote()])
  assert.deepEqual([p.toApplyLocally.length, p.toPush.length, p.newLocal.length, p.unchanged], [0, 0, 0, 1])
  assert.match(p.notes[0], /1 show is in Home Media but not on AniList/)
  assert.equal(mergePlan('mal', [local()], []).toApplyLocally.length, 0)
})
test('matching uses the service\'s own id: AniList id for AniList, MAL id for MAL', () => {
  const a = local({ anime_id: 1, anilist_id: 100, mal_id: 999 }), b = local({ anime_id: 2, anilist_id: 999, mal_id: 200, title: 'B' })
  const r = remote({ anilistId: 100, malId: 200, progress: 9, updatedAt: T + HOUR })
  assert.equal(mergePlan('anilist', [a, b], [r]).toApplyLocally[0].anime_id, 1)
  assert.equal(mergePlan('mal', [a, b], [{ ...r, anilistId: null }]).toApplyLocally[0].anime_id, 2)
  // MAL entries carry no AniList id: a show without a MAL id here cannot be matched and is offered as new
  assert.equal(mergePlan('mal', [local({ mal_id: null })], [remote({ anilistId: null })]).newLocal.length, 1)
})
test('duplicate remote entries (custom lists) count once; the most recently changed copy is used', () => {
  const p = mergePlan('anilist', [local()], [remote({ progress: 6, updatedAt: T + HOUR }), remote({ progress: 7, updatedAt: T + 2 * HOUR }), remote({ progress: 6, updatedAt: T + HOUR })])
  assert.equal(p.toApplyLocally.length, 1); assert.deepEqual(p.toApplyLocally[0].patch, { progress: 7 })
  const fresh = mergePlan('anilist', [], [remote(), remote()])
  assert.equal(fresh.newLocal.length, 1)
})

console.log('\n[Linking AniList ids for shows matched by MAL id]')
test('MAL-imported show (no AniList id yet) is matched through idMal and gets its AniList id recorded', () => {
  const p = mergePlan('anilist', [local({ anilist_id: null })], [remote()])
  assert.deepEqual(p.toLink, [{ anime_id: 1, title: 'Show', anilist_id: 100 }])
  assert.deepEqual([p.unchanged, p.newLocal.length], [1, 0])
  assert.equal(summarise(p).links, 1)
})
test('the link is planned alongside field changes', () => {
  const p = mergePlan('anilist', [local({ anilist_id: null })], [remote({ progress: 9, updatedAt: T + HOUR })])
  assert.equal(p.toLink.length, 1); assert.deepEqual(p.toApplyLocally[0].patch, { progress: 9 })
})
test('an existing, different AniList id is never overwritten: conflict note, no link, no addition, no changes', () => {
  const p = mergePlan('anilist', [local({ anilist_id: 555 })], [remote({ progress: 9, updatedAt: T + HOUR })])
  assert.deepEqual([p.toLink.length, p.newLocal.length, p.toApplyLocally.length, p.toPush.length], [0, 0, 0, 0])
  assert.match(p.notes[0], /already linked to AniList #555/)
})
test('no link when another show here already owns that AniList id (it is the match instead)', () => {
  const owner = local({ anime_id: 1, anilist_id: 100, mal_id: 999 }), other = local({ anime_id: 2, anilist_id: null, mal_id: 200, title: 'Other' })
  const p = mergePlan('anilist', [owner, other], [remote()])
  assert.equal(p.toLink.length, 0); assert.equal(p.unchanged, 1)
})
test('two AniList entries pointing at one MAL id: only the first links', () => {
  const p = mergePlan('anilist', [local({ anilist_id: null })], [remote(), remote({ anilistId: 101 })])
  assert.deepEqual(p.toLink.map(l => l.anilist_id), [100]); assert.equal(p.newLocal.length, 0)
})
test('MAL pulls never link (MAL does not know AniList ids)', () => assert.equal(mergePlan('mal', [local({ anilist_id: null })], [remote({ anilistId: null })]).toLink.length, 0))
test('direct AniList match fills a missing MAL id (so a later MAL pull matches instead of duplicating)', () => {
  const p = mergePlan('anilist', [local({ mal_id: null })], [remote()])
  assert.deepEqual(p.toLink, [{ anime_id: 1, title: 'Show', mal_id: 200 }]); assert.equal(p.unchanged, 1)
  assert.equal(mergePlan('anilist', [local({ mal_id: null })], [remote({ malId: null })]).toLink.length, 0)
})
test('MAL id already owned by another show here → note, no link', () => {
  const p = mergePlan('anilist', [local({ mal_id: null }), local({ anime_id: 2, anilist_id: 777, mal_id: 200, title: 'Owner' })], [remote()])
  assert.equal(p.toLink.length, 0)
  assert.match(p.notes[0], /"Owner" already has that id here — not linked/)
})
test('an existing different MAL id is never replaced', () => assert.equal(mergePlan('anilist', [local({ mal_id: 999 })], [remote()]).toLink.length, 0))
test('idsToFill: only empty columns, only ids no other row owns, only sane ids', () => {
  const none = () => undefined
  assert.deepEqual(idsToFill({ id: 1, anilist_id: null, mal_id: 200 }, { anilist_id: 100, mal_id: 200 }, none), { anilist_id: 100 })
  assert.deepEqual(idsToFill({ id: 1, anilist_id: 555, mal_id: null }, { anilist_id: 100, mal_id: 200 }, none), { mal_id: 200 })
  assert.deepEqual(idsToFill({ id: 1, anilist_id: null, mal_id: null }, { anilist_id: 100, mal_id: 200 }, col => col === 'mal_id' ? 9 : undefined), { anilist_id: 100 })
  assert.deepEqual(idsToFill({ id: 1, anilist_id: null, mal_id: null }, { anilist_id: 100 }, () => 1), { anilist_id: 100 })
  assert.deepEqual(idsToFill({ id: 1, anilist_id: null, mal_id: null }, { anilist_id: -1, mal_id: 1.5 as any }, none), {})
})
test('two site-only AniList entries sharing one MAL id: the first is added, the second is a note (not a failure on every pull)', () => {
  const p = mergePlan('anilist', [], [remote({ title: 'First' }), remote({ anilistId: 101, title: 'Second' }), remote({ anilistId: 102, malId: null, title: 'No MAL id' })])
  assert.deepEqual(p.newLocal.map(r => r.title), ['First', 'No MAL id'])
  assert.match(p.notes[0], /^Second: AniList gives it the same MyAnimeList id \(#200\) as "First"/)
  // once "First" is in the library, "Second" is the already-linked conflict note — still not an addition
  const later = mergePlan('anilist', [local()], [remote(), remote({ anilistId: 101, title: 'Second' })])
  assert.equal(later.newLocal.length, 0); assert.match(later.notes[0], /already linked to AniList #100/)
})
test('placeAddition: none → create, one → reuse, same row twice → reuse, two different rows → reject', () => {
  assert.deepEqual(placeAddition(null, null), { action: 'create' })
  assert.deepEqual(placeAddition(undefined, undefined), { action: 'create' })
  assert.deepEqual(placeAddition(7, null), { action: 'reuse', id: 7 })
  assert.deepEqual(placeAddition(null, 8), { action: 'reuse', id: 8 })
  assert.deepEqual(placeAddition(7, 7), { action: 'reuse', id: 7 })
  assert.deepEqual(placeAddition(7, 8), { action: 'reject' })
})

console.log('\n[Preview summary]')
test('counts, readable rows, cap', () => {
  const p = mergePlan('anilist', [local()], [remote({ status: 'completed', progress: 12, score: 0, updatedAt: T + HOUR }), remote({ anilistId: 101, malId: 201, title: 'Other', score: 0 })])
  const s = summarise(p)
  assert.deepEqual([s.updates, s.additions, s.pushes, s.links, s.unchanged, s.more], [1, 1, 1, 0, 0, 0])
  assert.deepEqual(s.changes[0], { title: 'Show', where: 'here', field: 'Status', from: 'Watching', to: 'Completed' })
  assert.deepEqual(s.changes.find(c => c.where === 'new'), { title: 'Other', where: 'new', field: 'New', from: '—', to: 'Watching · ep 5' })
  assert.deepEqual(s.changes.find(c => c.where === 'site'), { title: 'Show', where: 'site', field: 'Score', from: '—', to: '8' })
  const capped = summarise(p, 1)
  assert.equal(capped.changes.length, 1); assert.equal(capped.more, 3)
})

// ---- the database side, against a real (temporary) sql.js database ----
async function dbTests() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-sync-test-'))
  await initDatabase(path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'), path.join(dir, 'senpai.db'))
  const handlers: Record<string, (...a: any[]) => any> = {}
  registerAllHandlers({ handle: (name: string, fn: any) => { handlers[name] = fn } } as any)
  const call = (name: string, ...args: any[]) => handlers[name](null, ...args)
  const pushed: number[] = []
  onEntryChanged(id => pushed.push(id))

  // A finished 12-episode show, on the list at episode 3; and a show known only by its MAL id, not on the list.
  const a = call('db:upsertAnime', { anilist_id: 100, title: 'Show', episodes_total: 12, airing_status: 'FINISHED' })
  call('db:upsertLibraryEntry', { anime_id: a, my_status: 'watching', progress: 3 })
  const known = call('db:upsertAnime', { mal_id: 300, title: 'Known by MAL id' })
  const m400 = call('db:upsertAnime', { mal_id: 400, title: 'Owns MAL 400' })
  const a500 = call('db:upsertAnime', { anilist_id: 500, title: 'Owns AniList 500' })
  pushed.length = 0

  console.log('\n[Applying a pull to the database]')
  const res = applySync(
    [{ anime_id: a, patch: { progress: 12 } }, { anime_id: 9999, patch: { progress: 1 } }],
    [
      { anilist_id: 101, mal_id: 201, title: 'Brand new', entry: { my_status: 'completed', progress: 24, my_score: 9, started_at: '2026-01-02', finished_at: '2026-02-03', rewatch_count: 1, source: 'anilist' } },
      { anilist_id: 102, mal_id: 300, title: 'Other title', entry: { my_status: 'plan_to_watch', progress: 0, my_score: null, started_at: null, finished_at: null, rewatch_count: 0, source: 'anilist' } },
      // ids owned by two different rows (MAL 400 → 'Owns MAL 400', AniList 500 → 'Owns AniList 500'): must be refused
      { anilist_id: 500, mal_id: 400, title: 'Split', entry: { my_status: 'completed', progress: 1, my_score: null, started_at: null, finished_at: null, rewatch_count: 0, source: 'anilist' } },
      { anilist_id: 100, mal_id: null, title: 'Show again', entry: { my_status: 'dropped', progress: 0, my_score: null, started_at: null, finished_at: null, rewatch_count: 0, source: 'anilist' } },
    ],
    [{ anime_id: a, mal_id: 400 }, { anime_id: a, mal_id: 200 }, { anime_id: known, mal_id: 301 }],
  )
  const entry = (id: number) => call('db:getLibraryEntry', id), anime = (id: number) => call('db:getAnime', id)
  test('counts: 1 updated (the unknown show is not created), 2 added (the listed one and the split one are refused), 1 linked', () =>
    assert.deepEqual(res, { updated: 1, added: 2, linked: 1, failed: 3, failedUpdates: [9999] }))
  test('a site-only show whose ids belong to two different shows is attached to neither, and neither row is touched', () => {
    assert.deepEqual(findAnimeIds(400, 500), { byMal: m400, byAniList: a500 })
    assert.equal(entry(m400), null); assert.equal(entry(a500), null)
    assert.deepEqual([anime(m400).anilist_id, anime(a500).mal_id], [null, null])
  })
  test('values are written exactly: progress 12 of 12 does NOT turn the status to Completed or invent dates', () => {
    const e = entry(a)
    assert.deepEqual([e.my_status, e.progress, e.started_at, e.finished_at], ['watching', 12, null, null])
  })
  test('nothing applied by a pull is pushed back to the sites', () => assert.deepEqual(pushed, []))
  test('an entry already in the list is never overwritten through the "new show" path', () => assert.equal(entry(a).my_status, 'watching'))
  test('remote-only show: bare anime row with ids + title, entry with the site\'s values', () => {
    const row = call('db:getAnimeByAnilistId', 101), e = entry(row.id)
    assert.deepEqual([row.mal_id, row.title, row.cover_url], [201, 'Brand new', null])
    assert.deepEqual([e.my_status, e.progress, e.my_score, e.started_at, e.finished_at, e.rewatch_count, e.source], ['completed', 24, 9, '2026-01-02', '2026-02-03', 1, 'anilist'])
  })
  test('addition path reuses the row already known by one id and fills in the other', () => {
    const row = anime(known)
    assert.deepEqual([row.anilist_id, row.mal_id, row.title], [102, 300, 'Known by MAL id'])
    assert.equal(entry(known).my_status, 'plan_to_watch')
    assert.equal(call('db:getAllAnime').filter((r: any) => r.mal_id === 300 || r.anilist_id === 102).length, 1)
  })
  test('links: an empty id is filled; an id another show owns is not taken; an existing id is never replaced', () => {
    assert.equal(anime(a).mal_id, 200)
    assert.equal(anime(known).mal_id, 300)
    assert.equal(call('db:getAnimeByMalId', 400).title, 'Owns MAL 400')
  })
  test('ordinary edits still follow progress and still notify sync', () => {
    call('db:upsertLibraryEntry', { anime_id: a, progress: 12 })
    assert.equal(entry(a).my_status, 'completed'); assert.deepEqual(pushed, [a])
  })
  test('the database file was written', () => assert.ok(fs.statSync(path.join(dir, 'senpai.db')).size > 0))

  console.log('\n[A pulled value keeps the site\'s own "last changed" time]')
  // One show on both sites. Here: score 8, last changed 08:00. AniList: score 6 at 09:00. MAL: score 7 at 10:00 (the latest word).
  const b = call('db:upsertAnime', { anilist_id: 600, mal_id: 700, title: 'Two sites' })
  call('db:upsertLibraryEntry', { anime_id: b, my_status: 'watching', progress: 5, my_score: 8 })
  applySync([{ anime_id: b, patch: { progress: 5 }, stamp: '2026-01-01 08:00:00' }], [])
  const mine = () => getSyncEntries().filter((e: any) => e.anime_id === b)
  const base = { anilistId: 600, malId: 700, title: 'Two sites', status: 'watching' as const, progress: 5, started_at: null, finished_at: null, rewatch: 0 }
  const onAniList = { ...base, score: 6, updatedAt: Date.UTC(2026, 0, 1, 9) }, onMal = { ...base, anilistId: null, score: 7, updatedAt: Date.UTC(2026, 0, 1, 10) }
  const first = mergePlan('anilist', mine(), [onAniList])
  applySync(first.toApplyLocally, [])
  test('the AniList value is written with AniList\'s time, not "now"', () => {
    assert.equal(first.toApplyLocally[0].stamp, '2026-01-01 09:00:00')
    assert.deepEqual([entry(b).my_score, entry(b).updated_at], [6, '2026-01-01 09:00:00'])
  })
  test('apply, then plan again → nothing to do', () => {
    const again = mergePlan('anilist', mine(), [onAniList])
    assert.deepEqual([again.unchanged, again.toApplyLocally.length, again.toPush.length], [1, 0, 0])
  })
  test('the later MAL edit then wins over the pulled AniList value (it is not sent the older one)', () => {
    const second = mergePlan('mal', mine(), [onMal])
    assert.equal(second.toPush.length, 0); assert.deepEqual(second.toApplyLocally[0].patch, { my_score: 7 })
    applySync(second.toApplyLocally, [])
    assert.deepEqual([entry(b).my_score, entry(b).updated_at], [7, '2026-01-01 10:00:00'])
  })
  test('a row that will also be sent keeps "now" (it differs from the site until the push lands)', () => {
    const p = mergePlan('mal', mine(), [{ ...onMal, score: 0, progress: 6, updatedAt: Date.UTC(2026, 0, 1, 11) }])
    assert.equal(p.toApplyLocally[0].stamp, null); assert.equal(p.toPush.length, 1)
    applySync(p.toApplyLocally, [])
    assert.ok(parseLocalTime(entry(b).updated_at)! > Date.UTC(2026, 0, 2))
  })
  test('a site-only show is added with the site\'s time; a nonsense stamp falls back to "now"', () => {
    applySync([], [
      { anilist_id: 610, mal_id: null, title: 'Stamped', stamp: toLocalTime(Date.UTC(2025, 5, 6, 7, 8, 9)), entry: { my_status: 'completed', progress: 1 } },
      { anilist_id: 611, mal_id: null, title: 'Bad stamp', stamp: "x'); DROP TABLE anime; --", entry: { my_status: 'completed', progress: 1 } },
    ])
    assert.equal(entry(call('db:getAnimeByAnilistId', 610).id).updated_at, '2025-06-06 07:08:09')
    assert.ok(parseLocalTime(entry(call('db:getAnimeByAnilistId', 611).id).updated_at)! > Date.UTC(2026, 0, 2))
  })

  console.log('\n[db:upsertAnime never gives a show an id another show has]')
  test('enriching a MAL-only row with an AniList id that another row owns writes the rest, not the id', () => {
    const malOnly = call('db:upsertAnime', { mal_id: 800, title: 'Bare' })
    const alOnly = call('db:upsertAnime', { anilist_id: 810, title: 'Has AniList 810' })
    assert.equal(call('db:upsertAnime', { mal_id: 800, anilist_id: 810, title: 'Enriched', cover_url: 'c.jpg' }), malOnly)
    assert.deepEqual([anime(malOnly).anilist_id, anime(malOnly).title, anime(malOnly).cover_url], [null, 'Enriched', 'c.jpg'])
    assert.equal(anime(alOnly).anilist_id, 810)
    assert.equal(call('db:getAllAnime').filter((r: any) => r.anilist_id === 810).length, 1)
  })
  test('an id nobody has is still written, and re-sending a row its own ids changes nothing', () => {
    const row = call('db:upsertAnime', { mal_id: 820, title: 'Free' })
    call('db:upsertAnime', { mal_id: 820, anilist_id: 830, title: 'Free' })
    call('db:upsertAnime', { mal_id: 820, anilist_id: 830, title: 'Free again' })
    assert.deepEqual([anime(row).anilist_id, anime(row).mal_id, anime(row).title], [830, 820, 'Free again'])
  })
  fs.rmSync(dir, { recursive: true, force: true })
}

dbTests().catch(e => { failed++; console.log(`  ✕ database tests crashed\n      ${e?.stack ?? e}`) }).finally(() => {
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})

// Tests for the discovery features' pure logic ("Because you watched" shelves, random pick, countdowns, trailer links).
// Run: npm run test:discovery
import assert from 'node:assert/strict'
import { buildBecauseShelves, pickRandom, pickSeeds, type RecNode } from '../src/lib/recommend'
import { mergeWorks, trailerLink, worksItems, type CardMedia } from '../src/lib/discovery'
import { animeLookupOrder, anilistPath, parseAnimeParam } from '../src/lib/watch'
import { nextAiringByAnime, timeUntil } from '../src/lib/upnext'
import type { AnimeWithEntry } from '../src/types'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}

/** A library show; the AniList id is the local id + 1000 unless given. */
function show(id: number, o: Record<string, unknown> = {}): AnimeWithEntry {
  const { my_status = 'completed', my_score = null, finished_at = null, last_watched_at = null, progress = 0, ...rest } = o
  return {
    id, anilist_id: id + 1000, mal_id: null, title: `Show ${id}`, title_en: null, airing_status: 'FINISHED', episodes_total: 12, ...rest,
    entry: { my_status, my_score, finished_at, last_watched_at, progress, rewatch_count: 0 },
  } as unknown as AnimeWithEntry
}
const rec = (id: number, idMal: number | null = null): RecNode =>
  ({ rating: 10, media: { id, idMal, title: { romaji: `Rec ${id}`, english: null }, coverImage: { large: '' }, meanScore: 80, genres: [], format: 'TV' } })
const recs = (...ids: number[]) => ids.map(id => rec(id))

console.log('\n[Because you watched: seeds]')
test('completed or scored 8+, most recently finished first', () => {
  const lib = [
    show(1, { finished_at: '2026-01-01' }),
    show(2, { finished_at: '2026-06-01' }),
    show(3, { my_status: 'watching', my_score: 9, last_watched_at: '2026-09-01T10:00:00Z' }),
    show(4, { my_status: 'watching', my_score: 7, last_watched_at: '2026-10-01T10:00:00Z' }), // not finished, not loved
    show(5, { my_status: 'plan_to_watch' }),
    show(6, { my_status: 'dropped', finished_at: '2026-11-01' }),
  ]
  assert.deepEqual(pickSeeds(lib).map(s => s.id), [3, 2, 1])
})
test('a completed show you scored low is not a seed; nor is one without an AniList id', () => {
  const lib = [show(1, { my_score: 4, finished_at: '2026-06-01' }), show(2, { my_score: 6 }), show(3, { anilist_id: null })]
  assert.deepEqual(pickSeeds(lib), [])
})
test('max is respected', () => {
  const lib = Array.from({ length: 10 }, (_, i) => show(i + 1, { finished_at: `2026-01-${10 + i}` }))
  assert.deepEqual(pickSeeds(lib, 2).map(s => s.id), [10, 9])
})

console.log('\n[Because you watched: shelves]')
test('a show appears on one shelf only (the first seed keeps it)', () => {
  const a = show(1), b = show(2)
  const by = new Map([[1001, recs(1, 2, 3, 4, 5)], [1002, recs(3, 4, 5, 6, 7, 8, 9)]])
  const out = buildBecauseShelves([a, b], by, [a, b])
  assert.deepEqual(out.map(s => [s.seed.id, s.items.map(m => m.id)]), [[1, [1, 2, 3, 4, 5]], [2, [6, 7, 8, 9]]])
})
test('skips what is in your lists (by AniList or MAL id), dismissed ids and duplicates within a seed', () => {
  const a = show(1), mine = show(2, { anilist_id: 50 }), malOnly = show(3, { anilist_id: null, mal_id: 777 })
  const by = new Map([[1001, [rec(50), rec(51, 777), rec(52), rec(53), rec(53), rec(54), rec(55), rec(56)]]])
  const out = buildBecauseShelves([a], by, [a, mine, malOnly], { exclude: new Set([52]) })
  assert.deepEqual(out[0].items.map(m => m.id), [53, 54, 55, 56])
})
test('thin shelves are dropped and do not use up a slot or reserve their shows', () => {
  const seeds = [show(1), show(2), show(3), show(4), show(5)]
  const by = new Map([[1001, recs(1, 2, 3, 4)], [1002, recs(5, 6)], [1003, recs(5, 6, 7, 8)], [1004, recs(9, 10, 11, 12)], [1005, recs(13, 14, 15, 16)]])
  const out = buildBecauseShelves(seeds, by, seeds)
  assert.deepEqual(out.map(s => s.seed.id), [1, 3, 4]) // 2 is too thin, 5 is past the limit of three
  assert.deepEqual(out[1].items.map(m => m.id), [5, 6, 7, 8])
})
test('a seed with no recommendations (fetch failed) is skipped; perShelf caps the row', () => {
  const a = show(1), b = show(2)
  const out = buildBecauseShelves([a, b], new Map([[1002, recs(1, 2, 3, 4, 5, 6)]]), [a, b], { perShelf: 5 })
  assert.deepEqual(out.map(s => [s.seed.id, s.items.length]), [[2, 5]])
})

test('sequels are skipped until you have seen the earlier season (same rule as Recommended for You)', () => {
  const sequelOf = (id: number, prequel: number): RecNode => ({ ...rec(id), media: { ...rec(id).media, relations: { edges: [{ relationType: 'PREQUEL', node: { id: prequel } }] } } })
  const a = show(1), seenS1 = show(2, { anilist_id: 70, my_status: 'watching' }), plannedS1 = show(3, { anilist_id: 80, my_status: 'plan_to_watch' })
  const by = new Map([[1001, [sequelOf(71, 70), sequelOf(81, 80), sequelOf(91, 90), ...recs(1, 2, 3)]]])
  const out = buildBecauseShelves([a], by, [a, seenS1, plannedS1])
  assert.deepEqual(out[0].items.map(m => m.id), [71, 1, 2, 3])
})

console.log('\n[Surprise me]')
const ptw = (id: number, o: Record<string, unknown> = {}) => show(id, { my_status: 'plan_to_watch', ...o })
test('only Plan to Watch shows are picked; an empty watchlist gives null', () => {
  const lib = [show(1), show(2, { my_status: 'watching' }), ptw(3)]
  for (const r of [0, 0.5, 0.999999]) assert.equal(pickRandom(lib, { random: () => r })?.id, 3)
  assert.equal(pickRandom([show(1)]), null)
  assert.equal(pickRandom([]), null)
})
test('finished shows are preferred, then airing ones, then upcoming', () => {
  const lib = [ptw(1, { airing_status: 'NOT_YET_RELEASED' }), ptw(2, { airing_status: 'RELEASING' }), ptw(3), ptw(4)]
  assert.equal(pickRandom(lib, { random: () => 0 })?.id, 3)
  assert.equal(pickRandom(lib, { random: () => 0.99 })?.id, 4)
  assert.equal(pickRandom(lib.slice(0, 2), { random: () => 0.99 })?.id, 2)
  assert.equal(pickRandom(lib.slice(0, 1), { random: () => 0.99 })?.id, 1)
})
test('random() returning exactly 1 stays in range', () => {
  assert.equal(pickRandom([ptw(1), ptw(2)], { random: () => 1 })?.id, 2)
})
test('maxEpisodes keeps short shows with a known length', () => {
  const lib = [ptw(1, { episodes_total: 24 }), ptw(2, { episodes_total: 12 }), ptw(3, { episodes_total: null })]
  for (const r of [0, 0.5, 0.99]) assert.equal(pickRandom(lib, { maxEpisodes: 13, random: () => r })?.id, 2)
  assert.equal(pickRandom(lib, { maxEpisodes: 6 }), null)
})
test('excludeId avoids the current pick; null when it was the only one', () => {
  const lib = [ptw(1), ptw(2)]
  for (const r of [0, 0.99]) assert.equal(pickRandom(lib, { excludeId: 1, random: () => r })?.id, 2)
  assert.equal(pickRandom([ptw(1)], { excludeId: 1 }), null)
})

console.log('\n[Trailer links]')
test('YouTube id (with AniList\'s stray whitespace) → watch URL + thumbnail on fixed hosts', () => {
  assert.deepEqual(trailerLink({ id: 'LHtdKWJdif4\t', site: 'youtube' }), {
    site: 'YouTube', url: 'https://www.youtube.com/watch?v=LHtdKWJdif4', thumbnail: 'https://i.ytimg.com/vi/LHtdKWJdif4/hqdefault.jpg',
  })
  assert.equal(trailerLink({ id: ' a-b_c1234XY ', site: 'YouTube' })?.url, 'https://www.youtube.com/watch?v=a-b_c1234XY')
})
test('Dailymotion id → video URL', () => {
  assert.equal(trailerLink({ id: 'x8abc12', site: 'dailymotion' })?.url, 'https://www.dailymotion.com/video/x8abc12')
})
test('other sites, missing data and non-strings are refused', () => {
  for (const t of [null, undefined, {}, { id: 'LHtdKWJdif4' }, { id: 'LHtdKWJdif4', site: 'vimeo' }, { id: 'LHtdKWJdif4', site: '' },
    { id: 12345678901, site: 'youtube' }, { id: ['LHtdKWJdif4'], site: 'youtube' }, { id: 'LHtdKWJdif4', site: { toString: () => 'youtube' } }])
    assert.equal(trailerLink(t as any), null)
})
test('hostile ids never reach a URL', () => {
  for (const id of ['short', 'LHtdKWJdif4extra']) assert.equal(trailerLink({ id, site: 'youtube' }), null) // wrong length
  assert.equal(trailerLink({ id: 'x'.repeat(21), site: 'dailymotion' }), null)
  const hostile = ['', ' ', 'LHtdKWJd/f4', '../../../etc', 'LHtdKWJdi&x', 'LHtdKWJdi#x', 'LHtdKWJdi?x', 'LHtdKW%2Fif4',
    'javascript:alert(1)', 'https://evil.example/', '//evil.example', 'LHtdK\nJdif4', 'LHtdK Jdif4', '@evil.examp', 'LHtdKWJdif4@evil.example', 'ＬHtdKWJdif4', '"><script>']
  for (const id of hostile) for (const site of ['youtube', 'dailymotion'])
    assert.equal(trailerLink({ id, site }), null, `${site}: ${JSON.stringify(id)}`)
})
test('whatever is accepted parses to https on the expected host', () => {
  for (const [t, host, thumbHost] of [[{ id: '-_-_-_-_-_-', site: 'youtube' }, 'www.youtube.com', 'i.ytimg.com'], [{ id: 'x1', site: 'dailymotion' }, 'www.dailymotion.com', 'www.dailymotion.com']] as const) {
    const link = trailerLink(t)!
    for (const [u, h] of [[link.url, host], [link.thumbnail, thumbHost]]) {
      const parsed = new URL(u)
      assert.equal(parsed.protocol, 'https:'); assert.equal(parsed.host, h); assert.equal(parsed.username, '')
    }
  }
})

console.log('\n[Studio / staff pages]')
const card = (id: number, o: Record<string, unknown> = {}) => ({ id, idMal: null, type: 'ANIME', isAdult: false, title: { romaji: `M${id}`, english: null }, ...o }) as unknown as CardMedia
test('adult titles, manga and empty nodes are dropped', () => {
  const out = worksItems([{ media: card(1) }, { media: card(2, { isAdult: true }) }, { media: card(3, { type: 'MANGA' }) }, { media: null }, { media: card(4, { type: undefined }) }])
  assert.deepEqual(out.map(i => i.media.id), [1, 4])
})
test('one card per show; different roles are joined, repeats are not', () => {
  const out = worksItems([{ media: card(1), role: 'as Eren' }, { media: card(2), role: null }, { media: card(1), role: 'Theme Song' }, { media: card(1), role: 'as Eren' }, { media: card(2), role: 'Director' }])
  assert.deepEqual(out.map(i => [i.media.id, i.role]), [[1, 'as Eren · Theme Song'], [2, 'Director']])
})

test('paging: a later page adds roles to a show already listed instead of dropping it', () => {
  const page1 = worksItems([{ media: card(1), role: 'as Eren' }, { media: card(2), role: 'as Sabito' }])
  const out = mergeWorks(page1, worksItems([{ media: card(1), role: 'Theme Song' }, { media: card(3), role: 'as Shouto' }, { media: card(2), role: 'as Sabito' }]))
  assert.deepEqual(out.map(i => [i.media.id, i.role]), [[1, 'as Eren · Theme Song'], [2, 'as Sabito'], [3, 'as Shouto']])
  assert.equal(page1[0].role, 'as Eren') // the earlier list is not mutated (it is also the session cache)
})
test('paging with a sort keeps the whole list ordered: popularity, or newest with undated titles first', () => {
  const pop = (id: number, popularity: number) => ({ media: card(id, { popularity }) })
  assert.deepEqual(mergeWorks([pop(1, 900), pop(2, 100)], [pop(3, 500), pop(4, 50)], 'POPULARITY_DESC').map(i => i.media.id), [1, 3, 2, 4])
  const on = (id: number, year: number | null, month: number | null = null) => ({ media: card(id, { startDate: { year, month, day: null } }) })
  assert.deepEqual(mergeWorks([on(1, 2024, 4), on(2, 2019, 1)], [on(3, null), on(4, 2024, 10), on(5, 2024), on(6, null)], 'START_DATE_DESC').map(i => i.media.id), [3, 6, 4, 1, 5, 2])
  assert.deepEqual(mergeWorks([pop(2, 100)], [pop(1, 900)]).map(i => i.media.id), [2, 1]) // no sort → arrival order (studio pages)
})

console.log('\n[Show page route]')
test('AniList ids get their own route form; plain numbers stay local ids', () => {
  assert.equal(anilistPath(21), '/anime/al-21')
  assert.deepEqual(parseAnimeParam('al-21'), { anilistId: 21 })
  assert.deepEqual(parseAnimeParam('21'), { localId: 21 })
  assert.deepEqual(parseAnimeParam(anilistPath(16498).split('/').pop()), { anilistId: 16498 })
})
test('lookup order: al-<n> never touches local row ids; a plain number is local first, then the legacy AniList fallback', () => {
  assert.deepEqual(animeLookupOrder('al-21').map(s => s.by), ['anilist', 'remote'])
  assert.deepEqual(animeLookupOrder('21'), [{ by: 'local', id: 21 }, { by: 'anilist', id: 21 }, { by: 'remote', id: 21 }])
  assert.deepEqual(animeLookupOrder('nope'), [])
  assert.deepEqual(animeLookupOrder(undefined), [])
})
test('anything else is refused', () => {
  for (const bad of [undefined, null, '', '0', 'al-0', 'al-', 'al', '-1', '1.5', '1e3', ' 21', '21 ', 'AL-21', 'al-21x', 'al--21', 'mal-21', 'NaN', '021', '99999999999'])
    assert.equal(parseAnimeParam(bad), null, JSON.stringify(bad))
})

console.log('\n[Countdown]')
const NOW = Date.parse('2026-12-04T12:00:00Z')
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR
test('timeUntil: days + hours, hours + minutes, minutes', () => {
  assert.equal(timeUntil(NOW + 2 * DAY + 4 * HOUR + 59 * MIN, NOW), '2d 4h')
  assert.equal(timeUntil(NOW + DAY, NOW), '1d 0h')
  assert.equal(timeUntil(NOW + DAY - 1000, NOW), '23h 59m')
  assert.equal(timeUntil(NOW + 5 * HOUR + 7 * MIN, NOW), '5h 7m')
  assert.equal(timeUntil(NOW + HOUR, NOW), '1h 0m')
  assert.equal(timeUntil(NOW + 59 * MIN, NOW), '59m')
})
test('timeUntil: never shows less than a minute, and the past clamps to 1m', () => {
  assert.equal(timeUntil(NOW + 20_000, NOW), '1m')
  assert.equal(timeUntil(NOW, NOW), '1m')
  assert.equal(timeUntil(NOW - DAY, NOW), '1m')
})
test('nextAiringByAnime: earliest episode still to air per show; aired and undated rows are ignored', () => {
  const at = (ms: number) => new Date(ms).toISOString()
  const rows = [
    { anime_id: 1, episode: 8, airing_at: at(NOW - DAY) },
    { anime_id: 1, episode: 10, airing_at: at(NOW + 8 * DAY) },
    { anime_id: 1, episode: 9, airing_at: at(NOW + DAY) },
    { anime_id: 2, episode: 3, airing_at: at(NOW - HOUR) },
    { anime_id: 3, episode: 1, airing_at: 'not a date' },
    { anime_id: 4, episode: 5, airing_at: at(NOW) }, // airing this instant counts as aired (same rule as latestAired)
  ]
  const m = nextAiringByAnime(rows, NOW)
  assert.deepEqual([...m.keys()], [1])
  assert.equal(m.get(1)!.episode, 9)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

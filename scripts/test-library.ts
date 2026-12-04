// Tests for My List's pure logic (filters, sort, tags, bulk edits). Run: npm run test:library
import assert from 'node:assert/strict'
import { NO_FILTERS, activeFilterCount, addTag, bulkPatch, formatTags, hasTag, matchesFilters, parseFilters, parseTags, removeTag, renameTag, sortLibrary, tagCounts, yearInRange,
  type LibraryItem } from '../src/lib/library'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}

let nextId = 1
/** A list item; `entry` fields can be given flat alongside the show's. */
function item(over: Record<string, unknown> = {}): LibraryItem {
  const id = nextId++
  const { my_score = null, progress = 0, last_watched_at = null, custom_tags = null, my_status = 'watching', finished_at = null, ...show } = over
  return {
    id, title: `Show ${id}`, title_en: null, genres: '[]', tags: '[]', format: 'TV', season_year: 2020, studio: null, airing_status: 'FINISHED',
    ...show,
    entry: { id, anime_id: id, my_status, my_score, progress, last_watched_at, custom_tags, finished_at },
  } as unknown as LibraryItem
}
const f = (over: Partial<typeof NO_FILTERS>) => ({ ...NO_FILTERS, ...over })
const titles = (list: LibraryItem[]) => list.map(i => i.title)

console.log('filters')
test('no filters lets everything through', () => {
  assert.equal(matchesFilters(item(), NO_FILTERS), true)
  assert.equal(matchesFilters(item({ genres: null, tags: 'not json', season_year: null, format: null }), NO_FILTERS), true)
})
test('genres: a show needs every picked genre; AniList tags (Isekai) count too', () => {
  const show = item({ genres: '["Action","Comedy"]', tags: '["Isekai"]' })
  assert.equal(matchesFilters(show, f({ genres: ['Action'] })), true)
  assert.equal(matchesFilters(show, f({ genres: ['Action', 'Isekai'] })), true)
  assert.equal(matchesFilters(show, f({ genres: ['Action', 'Drama'] })), false)
  assert.equal(matchesFilters(item({ genres: 'broken' }), f({ genres: ['Action'] })), false)
})
test('year: one year, a range, or "up to"', () => {
  assert.equal(yearInRange(2020, '2020', ''), true)
  assert.equal(yearInRange(2021, '2020', ''), false)
  assert.equal(yearInRange(2021, '2019', '2021'), true)
  assert.equal(yearInRange(2022, '2019', '2021'), false)
  assert.equal(yearInRange(2018, '2019', '2021'), false)
  assert.equal(yearInRange(2001, '', '2005'), true)
  assert.equal(yearInRange(2006, '', '2005'), false)
  assert.equal(yearInRange(null, '2020', ''), false)
  assert.equal(yearInRange(null, '', ''), true)
})
test('format, studio and airing status are exact matches', () => {
  const show = item({ format: 'MOVIE', studio: 'MAPPA', airing_status: 'RELEASING' })
  assert.equal(matchesFilters(show, f({ format: 'MOVIE', studio: 'MAPPA', airing: 'RELEASING' })), true)
  assert.equal(matchesFilters(show, f({ format: 'TV' })), false)
  assert.equal(matchesFilters(show, f({ studio: 'Madhouse' })), false)
  assert.equal(matchesFilters(show, f({ airing: 'FINISHED' })), false)
})
test('score range is inclusive and hides unscored shows', () => {
  assert.equal(matchesFilters(item({ my_score: 8 }), f({ scoreMin: '8', scoreMax: '9' })), true)
  assert.equal(matchesFilters(item({ my_score: 7 }), f({ scoreMin: '8' })), false)
  assert.equal(matchesFilters(item({ my_score: 10 }), f({ scoreMax: '9' })), false)
  assert.equal(matchesFilters(item({ my_score: null }), f({ scoreMax: '9' })), false)
})
test('tags: a show needs every picked tag, whatever the capitals', () => {
  const show = item({ custom_tags: 'Comfort shows,Rewatch' })
  assert.equal(matchesFilters(show, f({ tags: ['comfort shows'] })), true)
  assert.equal(matchesFilters(show, f({ tags: ['Comfort shows', 'Rewatch'] })), true)
  assert.equal(matchesFilters(show, f({ tags: ['Comfort shows', 'Gym'] })), false)
  assert.equal(matchesFilters(item(), f({ tags: ['Rewatch'] })), false)
})
test('count of active filters: a range or a multi-pick counts once', () => {
  assert.equal(activeFilterCount(NO_FILTERS), 0)
  assert.equal(activeFilterCount(f({ genres: ['Action', 'Drama'], yearFrom: '2019', yearTo: '2021', scoreMin: '7', audio: 'dub', tags: ['Gym'] })), 5)
})
test('saved filters: round trip, and junk falls back to none', () => {
  const saved = f({ genres: ['Action'], yearFrom: '2019', studio: 'MAPPA', tags: ['Comfort shows'] })
  assert.deepEqual(parseFilters(JSON.stringify(saved)), saved)
  assert.deepEqual(parseFilters(null), NO_FILTERS)
  assert.deepEqual(parseFilters('{oops'), NO_FILTERS)
  assert.deepEqual(parseFilters('null'), NO_FILTERS)
  assert.deepEqual(parseFilters('{"genres":"Action","format":3,"studio":"MAPPA"}'), f({ studio: 'MAPPA' }))
})

console.log('sort')
const a = item({ title: 'Bleach', title_en: 'Zebra', my_score: 7, progress: 3, season_year: 2004, last_watched_at: '2026-01-02' })
const b = item({ title: 'Akira', my_score: null, progress: 10, season_year: null, last_watched_at: null })
const c = item({ title: 'Monster', my_score: 10, progress: 0, season_year: 2023, last_watched_at: '2026-03-01' })
test('title sorts by the name shown (English when there is one)', () => assert.deepEqual(titles(sortLibrary([a, b, c], 'title')), ['Akira', 'Monster', 'Bleach']))
test('score: highest first, unscored last', () => assert.deepEqual(titles(sortLibrary([a, b, c], 'score')), ['Monster', 'Bleach', 'Akira']))
test('progress: furthest along first', () => assert.deepEqual(titles(sortLibrary([a, b, c], 'progress')), ['Akira', 'Bleach', 'Monster']))
test('year: newest first, unknown last', () => assert.deepEqual(titles(sortLibrary([a, b, c], 'year')), ['Monster', 'Bleach', 'Akira']))
test('last watched: most recent first, never watched last', () => assert.deepEqual(titles(sortLibrary([a, b, c], 'last_updated')), ['Monster', 'Bleach', 'Akira']))
test('sorting returns a copy', () => { const list = [a, b, c]; sortLibrary(list, 'title'); assert.deepEqual(list, [a, b, c]) })

console.log('tags')
test('reads what the show page used to write (plain commas, stray spaces)', () => {
  assert.deepEqual(parseTags('comfort, rewatch ,,gym'), ['comfort', 'rewatch', 'gym'])
  assert.deepEqual(parseTags(null), [])
  assert.deepEqual(parseTags(''), [])
})
test('round trip; duplicates collapse (first spelling wins); none = null', () => {
  assert.equal(formatTags(parseTags('Comfort shows,Rewatch')), 'Comfort shows,Rewatch')
  assert.equal(formatTags(['Gym', 'gym', ' GYM ']), 'Gym')
  assert.equal(formatTags([]), null)
  assert.equal(formatTags(['', '  ']), null)
})
test('add: appended once, commas in the name become spaces', () => {
  assert.equal(addTag(null, 'Comfort shows'), 'Comfort shows')
  assert.equal(addTag('Comfort shows', 'Rewatch'), 'Comfort shows,Rewatch')
  assert.equal(addTag('Comfort shows', 'comfort SHOWS'), 'Comfort shows')
  assert.equal(addTag('A', 'slow, cosy'), 'A,slow cosy')
  assert.equal(addTag('A', '   '), 'A')
})
test('remove: by name, last one out leaves null', () => {
  assert.equal(removeTag('A,B,C', 'b'), 'A,C')
  assert.equal(removeTag('A', 'A'), null)
  assert.equal(removeTag('A', 'Z'), 'A')
  assert.equal(removeTag(null, 'Z'), null)
})
test('rename: in place; onto an existing tag merges; other shows untouched', () => {
  assert.equal(renameTag('A,B,C', 'B', 'Bee'), 'A,Bee,C')
  assert.equal(renameTag('A,B,C', 'b', 'C'), 'A,C')
  assert.equal(renameTag('A,B', 'a', 'a'), 'a,B')
  assert.equal(renameTag('A,B', 'Z', 'Q'), 'A,B')
  assert.equal(renameTag(null, 'Z', 'Q'), null)
})
test('hasTag ignores capitals', () => {
  assert.equal(hasTag('Comfort shows,Rewatch', 'rewatch'), true)
  assert.equal(hasTag('Comfort shows', 'Comfort'), false)
})
test('all tags in use, with counts, A–Z', () => {
  assert.deepEqual(tagCounts([item({ custom_tags: 'Rewatch,Comfort' }), item({ custom_tags: 'comfort' }), item()]),
    [{ name: 'Comfort', count: 2 }, { name: 'Rewatch', count: 1 }])
})

console.log('bulk edit')
const today = '2026-12-04'
test('status: written only where it differs', () => {
  assert.deepEqual(bulkPatch(item({ my_status: 'watching' }), { status: 'on_hold' }, today), { my_status: 'on_hold' })
  assert.equal(bulkPatch(item({ my_status: 'on_hold' }), { status: 'on_hold' }, today), null)
})
test('completed: progress goes to the last episode and a finish date is set (an existing one is kept)', () => {
  assert.deepEqual(bulkPatch(item({ episodes_total: 12, progress: 3 }), { status: 'completed' }, today),
    { my_status: 'completed', progress: 12, finished_at: today })
  assert.deepEqual(bulkPatch(item({ episodes_total: null, progress: 3, finished_at: '2020-01-01' }), { status: 'completed' }, today),
    { my_status: 'completed', progress: 3, finished_at: '2020-01-01' })
})
test('completed: shows still airing or not out yet are left alone', () => {
  assert.equal(bulkPatch(item({ airing_status: 'RELEASING', episodes_total: 12 }), { status: 'completed' }, today), null)
  assert.equal(bulkPatch(item({ airing_status: 'NOT_YET_RELEASED' }), { status: 'completed' }, today), null)
  assert.deepEqual(bulkPatch(item({ airing_status: 'RELEASING' }), { status: 'dropped' }, today), { my_status: 'dropped' })
})
test('score: set, clear, and skip when unchanged', () => {
  assert.deepEqual(bulkPatch(item({ my_score: null }), { score: 8 }, today), { my_score: 8 })
  assert.deepEqual(bulkPatch(item({ my_score: 8 }), { score: null }, today), { my_score: null })
  assert.equal(bulkPatch(item({ my_score: 8 }), { score: 8 }, today), null)
  assert.equal(bulkPatch(item({ my_score: null }), { score: null }, today), null)
})
test('tag: added to what the show already has; skipped if it has it', () => {
  assert.deepEqual(bulkPatch(item({ custom_tags: 'Rewatch' }), { tag: ' Comfort shows ' }, today), { custom_tags: 'Rewatch,Comfort shows' })
  assert.equal(bulkPatch(item({ custom_tags: 'Rewatch' }), { tag: 'rewatch' }, today), null)
  assert.equal(bulkPatch(item(), { tag: ' , ' }, today), null)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

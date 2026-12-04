// Tests for My List's pure logic (filters, sort). Run: npm run test:library
import assert from 'node:assert/strict'
import { NO_FILTERS, activeFilterCount, matchesFilters, parseFilters, sortLibrary, yearInRange, type LibraryItem } from '../src/lib/library'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}

let nextId = 1
/** A list item; `entry` fields can be given flat alongside the show's. */
function item(over: Record<string, unknown> = {}): LibraryItem {
  const id = nextId++
  const { my_score = null, progress = 0, last_watched_at = null, custom_tags = null, my_status = 'watching', ...show } = over
  return {
    id, title: `Show ${id}`, title_en: null, genres: '[]', tags: '[]', format: 'TV', season_year: 2020, studio: null, airing_status: 'FINISHED',
    ...show,
    entry: { id, anime_id: id, my_status, my_score, progress, last_watched_at, custom_tags },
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
test('count of active filters: a range or a multi-pick counts once', () => {
  assert.equal(activeFilterCount(NO_FILTERS), 0)
  assert.equal(activeFilterCount(f({ genres: ['Action', 'Drama'], yearFrom: '2019', yearTo: '2021', scoreMin: '7', audio: 'dub' })), 4)
})
test('saved filters: round trip, and junk falls back to none', () => {
  const saved = f({ genres: ['Action'], yearFrom: '2019', studio: 'MAPPA' })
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

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

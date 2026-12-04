// Tests for the stats branch: streaks, year in review, command palette, update check. Run: npm run test:stats
import assert from 'node:assert/strict'
import { dayKey, streaks, wrapped, parseGenres, type WrappedShow, type WrappedRows } from '../src/lib/stats'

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

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

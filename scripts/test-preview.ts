// Tests for the pop-out card's trailer choice and facts (electron/trailer.ts). Run: npm run test:preview
import assert from 'node:assert/strict'
import { animeFacts, isTrailerFrame, pickTrailer, previewFacts, trailerEmbed, videoLanguages } from '../electron/trailer'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.message ?? e}`) }
}
const v = (key: string, type: string, o: Partial<{ official: boolean; lang: string; site: string; at: string }> = {}) =>
  ({ key, type, site: o.site ?? 'YouTube', official: o.official ?? true, iso_639_1: o.lang ?? 'en', published_at: o.at ?? '2025-01-01T00:00:00Z' })

console.log('\n[Which trailer]')
test('an official Trailer beats a Teaser, a Clip and Featurettes', () => {
  assert.equal(pickTrailer([v('clip00001', 'Clip'), v('teaser001', 'Teaser'), v('trailer01', 'Trailer'), v('feat00001', 'Featurette')], 'en'), 'trailer01')
})
test('no Trailer: the official Teaser', () => {
  assert.equal(pickTrailer([v('clip00001', 'Clip'), v('teaser001', 'Teaser', { official: false }), v('teaser002', 'Teaser')], 'en'), 'teaser002')
})
test('an official Teaser beats an unofficial Trailer', () => {
  assert.equal(pickTrailer([v('trailer01', 'Trailer', { official: false }), v('teaser001', 'Teaser')], 'en'), 'teaser001')
})
test('language: English, then the original language, then any', () => {
  assert.equal(pickTrailer([v('tamil0001', 'Trailer', { lang: 'ta' }), v('hindi0001', 'Trailer', { lang: 'hi' }), v('english01', 'Trailer')], 'ta'), 'english01')
  assert.equal(pickTrailer([v('hindi0001', 'Trailer', { lang: 'hi' }), v('tamil0001', 'Trailer', { lang: 'ta' })], 'ta'), 'tamil0001')
  assert.equal(pickTrailer([v('hindi0001', 'Trailer', { lang: 'hi' })], 'ta'), 'hindi0001')
})
test('newest first among equals', () => {
  assert.equal(pickTrailer([v('older0001', 'Trailer', { at: '2024-01-01' }), v('newer0001', 'Trailer', { at: '2025-06-01' })], 'en'), 'newer0001')
})
test('YouTube only, sane keys only; nothing usable → null (backdrop only)', () => {
  assert.equal(pickTrailer([v('vimeo0001', 'Trailer', { site: 'Vimeo' }), v('bad key/..', 'Trailer')], 'en'), null)
  assert.equal(pickTrailer(undefined, 'en'), null)
  assert.equal(pickTrailer([v('clip00001', 'Clip')], 'en'), null)
})

console.log('\n[Facts and the embed]')
test('runtime as "2h 15m" / "45m", seasons as "3 seasons" / "1 season", up to 3 genres, the trailer', () => {
  assert.deepEqual(previewFacts({ runtime: 135, release_date: '2024-05-01', vote_average: 8.14, vote_count: 900, genres: [{ name: 'Action' }, { name: 'Drama' }, { name: 'War' }, { name: 'History' }], original_language: 'en', videos: { results: [v('trailer01', 'Trailer')] } }, 'movie'),
    { year: '2024', rating: '★ 81%', length: '2h 15m', genres: ['Action', 'Drama', 'War'], trailer: 'trailer01' })
  assert.equal(previewFacts({ first_air_date: '2019-02-03', number_of_seasons: 2 }, 'tv').year, '2019')
  assert.equal(previewFacts({ runtime: 45 }, 'movie').length, '45m')
  assert.equal(previewFacts({ number_of_seasons: 3 }, 'tv').length, '3 seasons')
  assert.equal(previewFacts({ number_of_seasons: 1 }, 'tv').length, '1 season')
  assert.deepEqual(previewFacts(null, 'movie'), { year: null, rating: null, length: null, genres: [], trailer: null })
})
test('videos are asked in English, untagged and the title\'s own language (once each)', () => {
  assert.equal(videoLanguages('ta'), 'en,null,ta')
  assert.equal(videoLanguages('en'), 'en,null')
  assert.equal(videoLanguages(undefined), 'en,null')
  assert.equal(videoLanguages('x;y'), 'en,null')
})
test('the embed: youtube-nocookie, muted, looping, from 10 s; the Referer rule matches only its embed frames', () => {
  const url = trailerEmbed('trailer01')
  assert.ok(url.startsWith('https://www.youtube-nocookie.com/embed/trailer01?'))
  for (const p of ['autoplay=1', 'mute=1', 'controls=0', 'playsinline=1', 'loop=1', 'playlist=trailer01', 'start=10']) assert.ok(url.includes(p), p)
  assert.equal(isTrailerFrame({ url, resourceType: 'subFrame' }), true)
  assert.equal(isTrailerFrame({ url, resourceType: 'mainFrame' }), false)
  assert.equal(isTrailerFrame({ url: 'https://www.youtube.com/embed/x', resourceType: 'subFrame' }), false)
  assert.equal(isTrailerFrame({ url: 'https://evil.com/www.youtube-nocookie.com/embed/x', resourceType: 'subFrame' }), false)
})

test('anime: AniList facts line and its own YouTube trailer only', () => {
  assert.deepEqual(animeFacts({ trailer: { id: 'abc123XYZ', site: 'youtube' }, seasonYear: 2023, meanScore: 88, episodes: 12, genres: ['Action', 'Drama', 'Fantasy', 'Mystery'] }),
    { year: '2023', rating: '★ 88%', length: '12 eps', genres: ['Action', 'Drama', 'Fantasy'], trailer: 'abc123XYZ' })
  assert.equal(animeFacts({ trailer: { id: 'x1y2z3w4', site: 'dailymotion' } }).trailer, null)
  assert.equal(animeFacts({ trailer: null, episodes: 1 }).length, '1 ep')
  assert.deepEqual(animeFacts(null), { year: null, rating: null, length: null, genres: [], trailer: null })
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

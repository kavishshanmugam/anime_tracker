// Tests for the player's pure logic and injected scripts. Run: npm run test:player
import assert from 'node:assert/strict'
import { PLAYER_HOOK_SOURCE } from '../electron/player-hook'
import { pngFromDataUrl, rectInTop, savePng, screenshotFileName } from '../electron/screenshot'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { STILL_WATCHING_AFTER, bingeStep, episodeTag, shouldAskStillWatching, sleepDue, sleepRemaining, startSleep } from '../src/lib/player'
import { mergeShowPrefs, withShowPrefs } from '../src/lib/showprefs'
import { VO_CLEAR, VO_PINNED, VO_PIN_VIDEO, voListen } from '../electron/stream-resolver'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}
/** Injected scripts are built from strings — make sure they at least parse. */
const parses = (script: string) => { new Function(`return ${script}`) }

console.log('injected scripts')
test('player hook source parses', () => { new Function(PLAYER_HOOK_SOURCE) })
test('video-only scripts parse', () => { for (const s of [VO_CLEAR, VO_PINNED, VO_PIN_VIDEO, voListen('tok"en')]) parses(s) })

console.log('video box for the capture fallback')
const view = { w: 900, h: 500 }
test('video in the top document: its own box, clamped to the viewport', () => {
  assert.deepEqual(rectInTop({ x: 10, y: 20, w: 640, h: 360 }, [], view), { x: 10, y: 20, width: 640, height: 360 })
  assert.deepEqual(rectInTop({ x: -50, y: 400, w: 1000, h: 300 }, [], view), { x: 0, y: 400, width: 900, height: 100 })
})
test('offsets add up through nested iframes (innermost first)', () => {
  // video fills a 500x280 player frame, which sits at (0,18) in a 640x360 frame, which sits at (23,83) in the page
  assert.deepEqual(rectInTop({ x: 0, y: 0, w: 500, h: 280 }, [{ x: 0, y: 18, w: 500, h: 280 }, { x: 23, y: 83, w: 640, h: 360 }], view),
    { x: 23, y: 101, width: 500, height: 280 })
})
test('clipped by each frame it sits in', () => {
  // video overflows its 300x200 frame; that frame is half scrolled out of the top of the page
  assert.deepEqual(rectInTop({ x: -20, y: -10, w: 800, h: 450 }, [{ x: 100, y: -100, w: 300, h: 200 }], view),
    { x: 100, y: 0, width: 300, height: 100 })
})
test('video-only (frames pinned to the viewport) gives the whole viewport', () => {
  assert.deepEqual(rectInTop({ x: 0, y: 0, w: 900, h: 500 }, [{ x: 0, y: 0, w: 900, h: 500 }, { x: 0, y: 0, w: 900, h: 500 }], view),
    { x: 0, y: 0, width: 900, height: 500 })
})
test('unusable input or an off-screen video → null (caller captures the whole page)', () => {
  assert.equal(rectInTop(undefined, [], view), null)
  assert.equal(rectInTop({ x: 0, y: 0, w: NaN, h: 10 }, [], view), null)
  assert.equal(rectInTop({ x: 0, y: 0, w: 100, h: 100 }, [null as any], view), null)
  assert.equal(rectInTop({ x: 0, y: 0, w: 100, h: 100 }, [{ x: 'a' } as any], view), null)
  assert.equal(rectInTop({ x: 0, y: 2000, w: 640, h: 360 }, [], view), null) // scrolled out of view
  assert.equal(rectInTop({ x: 0, y: 0, w: 640, h: 360 }, [{ x: 0, y: 600, w: 640, h: 360 }], view), null)
  assert.equal(rectInTop({ x: 0, y: 0, w: 4, h: 4 }, [], view), null)
})

console.log('screenshots')
// 1x1 transparent PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
test('file name: "<show> - E<ep> - <mm.ss>.png"', () => {
  assert.equal(screenshotFileName('Frieren', 5, 754.9), 'Frieren - E5 - 12.34.png')
  assert.equal(screenshotFileName('Long Movie', 1, 5025), 'Long Movie - E1 - 83.45.png')
  assert.equal(screenshotFileName('X', 2, 9), 'X - E2 - 00.09.png')
})
test('file name: illegal characters, path tricks and junk input are neutralised', () => {
  assert.equal(screenshotFileName('Re:Zero / "Starting" <Life>?*|\\', 3, 61), 'Re Zero Starting Life - E3 - 01.01.png')
  assert.equal(screenshotFileName('..\\..\\Windows\\evil', 1, 0), 'Windows evil - E1 - 00.00.png')
  assert.equal(screenshotFileName('../../etc/passwd\u0000', 1, 0), 'etc passwd - E1 - 00.00.png')
  assert.equal(screenshotFileName('...', 'abc', NaN), 'Home Media - E0 - 00.00.png')
  assert.equal(screenshotFileName(null, -4, -10), 'Home Media - E0 - 00.00.png')
  assert.equal(screenshotFileName('trailing dots. . ', 1, 0), 'trailing dots - E1 - 00.00.png')
  const long = screenshotFileName('a'.repeat(500), 1, 0)
  assert.ok(long.length < 110, String(long.length))
  for (const n of ['a/b', 'a\\b', 'C:\\x', '\u0001x']) assert.ok(!/[<>:"/\\|?*\u0000-\u001f]/.test(screenshotFileName(n, 1, 1)), n)
})
test('payload must be a real PNG data URL', () => {
  assert.ok(pngFromDataUrl(PNG))
  assert.equal(pngFromDataUrl(PNG.replace('image/png', 'image/jpeg')), null)
  assert.equal(pngFromDataUrl('data:image/png;base64,' + Buffer.from('<script>alert(1)</script>').toString('base64')), null) // wrong magic bytes
  assert.equal(pngFromDataUrl('data:image/png;base64,@@@@'), null)
  assert.equal(pngFromDataUrl('C:\\Windows\\win.ini'), null)
  assert.equal(pngFromDataUrl(undefined), null)
  assert.equal(pngFromDataUrl({ dataUrl: PNG }), null)
})
test('payload over the size cap is refused', () => {
  assert.equal(pngFromDataUrl(PNG + 'A'.repeat(60 * 1024 * 1024)), null)
})
test('saving never overwrites and stays inside the folder', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senpai-shot-'))
  const png = pngFromDataUrl(PNG)!
  const a = savePng(path.join(dir, 'Senpai'), 'Show - E1 - 00.01.png', png)
  const b = savePng(path.join(dir, 'Senpai'), 'Show - E1 - 00.01.png', png)
  const c = savePng(path.join(dir, 'Senpai'), '..\\..\\escape.png', png)
  assert.equal(path.basename(a), 'Show - E1 - 00.01.png')
  assert.equal(path.basename(b), 'Show - E1 - 00.01 (2).png')
  assert.equal(path.dirname(c), path.join(dir, 'Senpai'))
  assert.ok(fs.readFileSync(a).equals(png))
  fs.rmSync(dir, { recursive: true, force: true })
})

console.log('still watching?')
test('asks after 3 hands-off episodes, not before', () => {
  assert.equal(STILL_WATCHING_AFTER, 3)
  let n = 0
  const asked: boolean[] = []
  for (let ep = 0; ep < 4; ep++) { asked.push(shouldAskStillWatching(n)); n = bingeStep(n, 'auto') }
  assert.deepEqual(asked, [false, false, false, true])
})
test('any input starts the count over', () => {
  let n = bingeStep(bingeStep(0, 'auto'), 'auto')
  n = bingeStep(n, 'input')
  assert.equal(n, 0)
  n = bingeStep(bingeStep(n, 'auto'), 'auto')
  assert.equal(shouldAskStillWatching(n), false)
  assert.equal(shouldAskStillWatching(bingeStep(n, 'auto')), true)
})
test('custom limit', () => {
  assert.equal(shouldAskStillWatching(1, 1), true)
  assert.equal(shouldAskStillWatching(0, 1), false)
})

console.log('sleep timer')
test('off never fires', () => {
  const t = startSleep('off', 1000)
  assert.equal(sleepDue(t, 9e15, true), false)
  assert.equal(sleepRemaining(t, 0), null)
})
test('timed: fires when the minutes are up, shows the time left', () => {
  const t = startSleep(15, 1_000_000)
  assert.deepEqual(t, { mode: 'time', until: 1_000_000 + 15 * 60_000 })
  assert.equal(sleepRemaining(t, 1_000_000), 900)
  assert.equal(sleepRemaining(t, 1_000_000 + 60_500), 840) // rounds up: 839.5 s left
  assert.equal(sleepDue(t, 1_000_000 + 15 * 60_000 - 1, true), false) // an episode ending early doesn't fire it
  assert.equal(sleepDue(t, 1_000_000 + 15 * 60_000, false), true)
  assert.equal(sleepRemaining(t, 1_000_000 + 99 * 60_000), 0)
})
test('end of this episode: fires only when the episode ends', () => {
  const t = startSleep('episode', 0)
  assert.equal(sleepDue(t, 9e15, false), false)
  assert.equal(sleepDue(t, 0, true), true)
  assert.equal(sleepRemaining(t, 0), null)
})

console.log('per-show memory')
test('a show with no memory gets the global defaults untouched', () => {
  const global = { rate: 1.25, autoplay: true }
  assert.equal(withShowPrefs(global, undefined), global)
  assert.equal(withShowPrefs(global, {}), global)
  assert.equal(withShowPrefs(global, { providerId: 'x' }), global)
})
test("a show's speed wins over the global one, other settings fall through", () => {
  assert.deepEqual(withShowPrefs({ rate: 1, autoplay: false }, { rate: 1.5 }), { rate: 1.5, autoplay: false })
  assert.deepEqual(withShowPrefs({ rate: 1 }, { rate: 0 }), { rate: 1 }) // junk is ignored
  assert.deepEqual(withShowPrefs({ rate: 1 }, { rate: 'fast' as any }), { rate: 1 })
})
test('remembering merges per show and keeps shows apart', () => {
  let all = mergeShowPrefs({}, 7, { rate: 1.5 }, 100)
  all = mergeShowPrefs(all, 7, { providerId: 'gogo' }, 200)
  all = mergeShowPrefs(all, 8, { rate: 2 }, 300)
  assert.deepEqual(all['7'], { rate: 1.5, providerId: 'gogo', at: 200 })
  assert.deepEqual(all['8'], { rate: 2, at: 300 })
  assert.deepEqual(mergeShowPrefs(all, 7, { rate: 1 }, 400)['7'], { rate: 1, providerId: 'gogo', at: 400 })
})
test('only the most recently touched shows are kept', () => {
  let all = {}
  for (let i = 1; i <= 5; i++) all = mergeShowPrefs(all, i, { rate: 1 }, i, 3)
  assert.deepEqual(Object.keys(all).sort(), ['3', '4', '5'])
})

console.log('filler / recap tag')
test('reads optional flags defensively', () => {
  assert.equal(episodeTag({ number: 1, title: 'x', filler: true }), 'Filler')
  assert.equal(episodeTag({ number: 1, recap: true }), 'Recap')
  assert.equal(episodeTag({ number: 1, filler: true, recap: true }), 'Filler')
  assert.equal(episodeTag({ number: 1, title: 'x' }), null)
  assert.equal(episodeTag({ filler: 'yes' }), null)
  assert.equal(episodeTag(undefined), null)
  assert.equal(episodeTag(null), null)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

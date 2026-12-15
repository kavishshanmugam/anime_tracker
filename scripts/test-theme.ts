// Tests for the theme: stored-value parsing, 'system' resolution, and palette contrast. Run: npm run test:theme
import assert from 'node:assert/strict'
import { ACCENTS, PALETTES, channels, contrast, parseAccent, parseTheme, resolveTheme, type Theme } from '../src/lib/theme'
import { dirOf, isBackKey, nextFocus } from '../src/lib/tv'

let passed = 0, failed = 0
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e.message}`) }
}

console.log('\n[Theme preference]')
test('stored value: only light / system are honoured, anything else is dark', () => {
  assert.equal(parseTheme('light'), 'light')
  assert.equal(parseTheme('system'), 'system')
  for (const v of ['dark', null, undefined, '', 'LIGHT', 'blue', 1, {}]) assert.equal(parseTheme(v), 'dark')
})
test('system follows the OS, explicit choices ignore it', () => {
  assert.equal(resolveTheme('system', true), 'light')
  assert.equal(resolveTheme('system', false), 'dark')
  assert.equal(resolveTheme('dark', true), 'dark')
  assert.equal(resolveTheme('light', false), 'light')
})

console.log('\n[Palettes]')
test('hex → channels, contrast endpoints', () => {
  assert.equal(channels('#16191C'), '22 25 28')
  assert.equal(Math.round(contrast('#000000', '#FFFFFF')), 21)
  assert.equal(contrast('#7E7BF2', '#7E7BF2'), 1)
})
test('both palettes define the same tokens as #RRGGBB', () => {
  assert.deepEqual(Object.keys(PALETTES.light), Object.keys(PALETTES.dark))
  for (const t of ['dark', 'light'] as Theme[]) for (const hex of Object.values(PALETTES[t])) assert.match(hex, /^#[0-9A-F]{6}$/i)
})
for (const t of ['dark', 'light'] as Theme[]) {
  const p = PALETTES[t]
  const atLeast = (fg: string, bg: string, min: number) => {
    const r = contrast(p[fg], p[bg])
    assert.ok(r >= min, `${t}: ${fg} on ${bg} is ${r.toFixed(2)}, needs ${min}`)
  }
  test(`${t}: text-1 / text-2 reach AA (4.5) and text-3 reaches 3 on every surface`, () => {
    for (const bg of ['bg-0', 'bg-1', 'bg-2']) { atLeast('text-1', bg, 4.5); atLeast('text-2', bg, 4.5); atLeast('text-3', bg, 3) }
  })
  test(`${t}: accent and status colours are readable as text (4.5 on bg-0 / bg-1, 3 on bg-2)`, () => {
    for (const fg of ['accent', 'status-completed', 'status-onhold', 'status-dropped']) { atLeast(fg, 'bg-0', 4.5); atLeast(fg, 'bg-1', 4.5); atLeast(fg, 'bg-2', 3) }
  })
}
test('light: white button labels reach AA on the accent and its hover shade', () => {
  assert.ok(contrast('#FFFFFF', PALETTES.light.accent) >= 4.5)
  assert.ok(contrast('#FFFFFF', PALETTES.light['accent-hover']) >= 4.5)
})

console.log('\n[Accent choices]')
test('stored accent: only known names, anything else is purple', () => {
  assert.equal(parseAccent('teal'), 'teal')
  for (const v of ['purple', null, '', 'TEAL', 'constructor', '__proto__', 3]) assert.equal(parseAccent(v), 'purple')
})
for (const [name, a] of Object.entries(ACCENTS)) {
  test(`${name}: readable as text and under white button labels in both themes`, () => {
    for (const t of ['dark', 'light'] as Theme[]) {
      const p = PALETTES[t], [accent, hover] = a[t]
      for (const hex of a[t]) assert.match(hex, /^#[0-9A-F]{6}$/i)
      const ok = (fg: string, bg: string, min: number, what: string) => { const r = contrast(fg, bg); assert.ok(r >= min, `${t} ${what}: ${r.toFixed(2)}, needs ${min}`) }
      ok(accent, p['bg-0'], 4.5, 'accent on bg-0'); ok(accent, p['bg-1'], 4.5, 'accent on bg-1'); ok(accent, p['bg-2'], 3, 'accent on bg-2')
      // White labels: AA on light; on dark at least 3 (bold button labels; the default purple scores 3.5).
      ok('#FFFFFF', accent, t === 'light' ? 4.5 : 3, 'white on accent')
      if (t === 'light') ok('#FFFFFF', hover, 4.5, 'white on hover')
    }
  })
}

console.log('\n[TV mode: arrow-key navigation]')
{
  const box = (left: number, top: number, w = 100, h = 150) => ({ left, top, right: left + w, bottom: top + h })
  // A shelf of posters (row 1), a second, offset row below it, and a nav bar above.
  const nav = [box(0, 0, 80, 30), box(100, 0, 80, 30), box(600, 0, 80, 30)]
  const row1 = [box(0, 100), box(120, 100), box(240, 100), box(360, 100)]
  const row2 = [box(60, 300), box(180, 300), box(300, 300)]
  const all = [...nav, ...row1, ...row2]
  const at = (b: { left: number; top: number }) => all.findIndex(x => x.left === b.left && x.top === b.top)
  test('left / right stay in the row, nearest first; nothing beyond the end', () => {
    assert.equal(nextFocus(all, row1[1], 'right'), at(row1[2]))
    assert.equal(nextFocus(all, row1[1], 'left'), at(row1[0]))
    assert.equal(nextFocus(all, row1[3], 'right'), -1)
    assert.equal(nextFocus(all, row1[0], 'left'), -1)
  })
  test('up / down go to the row above / below, overlapping items first, the nearest centre among them', () => {
    assert.equal(nextFocus(all, row1[1], 'down'), at(row2[0])) // both overlap by 40 with centres 60 to each side: a tie keeps the first
    assert.equal(nextFocus(all, box(130, 100), 'down'), at(row2[1])) // both overlap, same distance down: the nearer centre (230, not 110, from 180) wins
    assert.equal(nextFocus(all, row1[2], 'down'), at(row2[1]))
    assert.equal(nextFocus(all, row2[2], 'up'), at(row1[2])) // two items overlap it equally: the first one wins
    assert.equal(nextFocus(all, row1[0], 'up'), at(nav[0]))
    assert.equal(nextFocus(all, row1[3], 'up'), at(nav[2])) // no overlap: straight-ahead distance with the sideways cost
    assert.equal(nextFocus(all, row2[1], 'down'), -1)
  })
  test('the nearest row wins, even off to the side (a shelf card up to the hero buttons, not the top bar); the box itself and boxes behind never count', () => {
    const from = box(0, 0), ahead = box(0, 400), side = box(500, 170)
    assert.equal(nextFocus([from, side, ahead], from, 'down'), 1)
    const card = box(800, 600, 155, 230), heroBtn = box(20, 480, 150, 48), heroBtn2 = box(190, 480, 150, 48), topNav = box(820, 10, 80, 30)
    assert.equal(nextFocus([card, heroBtn, heroBtn2, topNav], card, 'up'), 2) // the hero button nearer sideways
    assert.equal(nextFocus([heroBtn2, topNav, box(300, 10, 80, 30)], heroBtn2, 'up'), 2) // then up to the bar
    assert.equal(nextFocus([from], from, 'down'), -1)
    assert.equal(nextFocus([box(0, 0), box(0, -200)], box(0, 0), 'down'), -1)
  })
  test('keys: arrows map to directions, Back / Escape / Backspace are "back"', () => {
    assert.deepEqual(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', 'a'].map(dirOf), ['up', 'down', 'left', 'right', null, null])
    assert.deepEqual(['Escape', 'Backspace', 'BrowserBack', 'GoBack', 'Enter', 'b'].map(isBackKey), [true, true, true, true, false, false])
  })
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

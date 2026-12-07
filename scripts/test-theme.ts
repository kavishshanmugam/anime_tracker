// Tests for the theme: stored-value parsing, 'system' resolution, and palette contrast. Run: npm run test:theme
import assert from 'node:assert/strict'
import { ACCENTS, PALETTES, channels, contrast, parseAccent, parseTheme, resolveTheme, type Theme } from '../src/lib/theme'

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

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

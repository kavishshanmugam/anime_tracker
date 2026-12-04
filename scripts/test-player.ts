// Tests for the player's pure logic and injected scripts. Run: npm run test:player
import assert from 'node:assert/strict'
import { PLAYER_HOOK_SOURCE } from '../electron/player-hook'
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

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)

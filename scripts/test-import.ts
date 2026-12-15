// Tests for the library file: importing a backup into a library whose ids collide, backups (usable files only, not
// twice the same, kept 5 + one a day), an unusable file at start, the rename retry, cache pruning, renderer-only keys.
// Run: npm run test:import
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { backupDatabase, fileOps, flushSave, getAppState, initDatabase, isDirty, recoveryNote, registerAllHandlers, replaceFile, setAppState } from '../electron/database'

let passed = 0, failed = 0
async function test(name: string, fn: () => void | Promise<void>) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`) } catch (e: any) { failed++; console.log(`  ✕ ${name}\n      ${e?.stack ?? e}`) }
}

;(async () => {
  const wasm = path.join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-media-import-')), file = path.join(dir, 'senpai.db')
  await initDatabase(wasm, file)
  const h: Record<string, (...a: any[]) => any> = {}
  registerAllHandlers({ handle: (name: string, fn: any) => { h[name] = fn } } as any)
  const call = (name: string, ...a: any[]) => h[name](null, ...a)

  console.log('\n[Import into a library whose ids collide]')
  // Here: id 1 = Naruto (MAL 20) with a watch event id 1; id 2 = The Matrix (TMDB movie 603).
  const naruto = call('db:upsertAnime', { mal_id: 20, title: 'Naruto' })
  const matrix = call('db:upsertAnime', { media_type: 'movie', tmdb_id: 603, title: 'The Matrix' })
  call('db:upsertLibraryEntry', { anime_id: naruto, my_status: 'watching', progress: 3 })
  call('db:addWatchEvent', { anime_id: naruto, episode: 3 })
  const backup = {
    // The file's id 1 is another title (Bleach); its id 7 is The Matrix again; its id 2 is Naruto (same MAL id).
    anime: [{ id: 1, mal_id: 269, title: 'Bleach' }, { id: 7, media_type: 'movie', tmdb_id: 603, title: 'The Matrix (1999)' }, { id: 2, mal_id: 20, title: 'Naruto' }, { id: 9 }],
    library_entry: [{ id: 1, anime_id: 1, my_status: 'completed', progress: 366 }, { id: 2, anime_id: 7, my_status: 'completed', progress: 1 }, { id: 3, anime_id: 9, my_status: 'watching' }],
    watch_event: [{ id: 1, anime_id: 2, episode: 4, watched_at: '2026-01-01 10:00:00' }, { id: 2, anime_id: 1, episode: 366, watched_at: '2026-01-02 10:00:00' }],
    app_state: [{ key: 'profile', value: '{"name":"x"}' }, { key: 'stream_state', value: '{"evil":1}' }, { key: 'tmdb', value: '{}' }],
  }
  await test('titles match by MAL / AniList / TMDB id, new ones get new ids; entries and events follow; local rows untouched', () => {
    const r = call('db:importData', JSON.stringify(backup))
    assert.equal(r.error, undefined)
    const all = call('db:getAllAnime')
    assert.deepEqual(all.map((a: any) => a.title).sort(), ['Bleach', 'Naruto', 'The Matrix (1999)'])
    const bleach = all.find((a: any) => a.title === 'Bleach').id
    assert.ok(bleach !== naruto && bleach !== matrix)
    assert.deepEqual([call('db:getLibraryEntry', naruto).progress, call('db:getLibraryEntry', bleach).progress, call('db:getLibraryEntry', matrix).my_status], [3, 366, 'completed'])
    assert.deepEqual(call('db:getWatchEvents', naruto).map((e: any) => e.episode).sort(), [3, 4]) // the local event kept, the file's added
    assert.deepEqual(call('db:getWatchEvents', bleach).map((e: any) => e.episode), [366])
    assert.equal(r.skipped, 4) // the title without a name, its entry, and the two machine-local keys
    assert.deepEqual([getAppState('profile'), getAppState('stream_state')], ['{"name":"x"}', null])
  })
  await test('importing the same file again adds no duplicate watch events', () => {
    call('db:importData', JSON.stringify(backup))
    assert.equal(call('db:getWatchEvents', naruto).length, 2)
  })
  await test('a partial backup (watch events only) attaches to the titles here by their own ids; an unknown id is skipped', () => {
    const r = call('db:importData', JSON.stringify({ watch_event: [{ anime_id: matrix, episode: 1, watched_at: '2026-02-01 10:00:00' }, { anime_id: 9999, episode: 1 }] }))
    assert.deepEqual([r.imported, r.skipped, call('db:getWatchEvents', matrix).length], [1, 1, 1])
  })
  await test('not a backup: said so, nothing imported', () => {
    assert.match(call('db:importData', 'nope').error, /not a Home Media backup/)
    assert.match(call('db:importData', '{"x":1}').error, /not a Home Media backup/)
  })
  await test('the export leaves machine-local keys out; the renderer cannot write accounts / tmdb / stream_state', () => {
    setAppState('stream_state', '{"approved":[]}')
    assert.ok(!JSON.parse(call('db:exportData')).app_state.some((r: any) => r.key === 'stream_state'))
    for (const k of ['accounts', 'tmdb', 'stream_state']) assert.equal(call('db:setAppState', k, '{}'), false)
    assert.equal(call('db:setAppState', 'profile', '{}'), true)
  })

  console.log('\n[Backups and an unusable file]')
  const bdir = path.join(dir, 'backups'), list = () => fs.readdirSync(bdir).sort()
  await test('a backup is taken before an import; the same file is not backed up twice', () => {
    const n = list().length
    assert.ok(n >= 1)
    flushSave(); backupDatabase()
    const m = list().length
    backupDatabase()
    assert.equal(list().length, m)
  })
  await test('kept: the last 5 plus the newest of each of the last 7 days', () => {
    for (const f of list()) fs.unlinkSync(path.join(bdir, f))
    const now = Date.parse('2026-12-16T12:00:00Z')
    for (let d = 10; d >= 0; d--) for (const hr of [1, 2]) {
      setAppState('n', `${d}-${hr}`) // a change, so the file differs
      backupDatabase(now - d * 86_400_000 + hr * 3_600_000)
    }
    const days = list().map(f => f.slice(7, 17))
    // 5 newest (today ×2, -1 ×2, -2 ×1) + one each for days -2 … -7 not yet kept.
    assert.equal(list().length, 10)
    assert.ok(!days.includes('2026-12-06') && days.includes('2026-12-09'))
  })
  await test('an empty or damaged library file is moved aside and the newest usable backup opened (with a note)', async () => {
    flushSave()
    fs.writeFileSync(path.join(bdir, 'senpai-2099-01-01T00-00-00-000Z.db'), 'garbage') // the newest is unusable: skipped
    fs.writeFileSync(file, '')
    await initDatabase(wasm, file)
    assert.equal(getAppState('n'), '0-2')
    assert.match(recoveryNote ?? '', /restored from the backup/)
    assert.ok(fs.readdirSync(dir).some(f => f.startsWith('senpai.db.broken-')))
    assert.equal(call('db:getAllAnime').length, 3)
  })
  await test('a locked file (EPERM) is renamed again a few times; still locked: the live file is left as it is, the changes stay dirty', () => {
    const a = path.join(dir, 'a.tmp'), b = path.join(dir, 'b.db')
    fs.writeFileSync(a, 'new'); fs.writeFileSync(b, 'old')
    let tries = 0
    assert.throws(() => replaceFile(a, b, () => { tries++; throw Object.assign(new Error('locked'), { code: 'EPERM' }) }), /locked/)
    assert.deepEqual([tries, fs.readFileSync(b, 'utf8')], [5, 'old'])
    let n = 0
    replaceFile(a, b, (f, t) => { if (n++ < 2) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); fs.renameSync(f, t) })
    assert.equal(fs.readFileSync(b, 'utf8'), 'new')
    // The database itself: a write whose rename keeps failing leaves senpai.db unchanged and the change pending.
    flushSave()
    const before = fs.readFileSync(file), rename = fileOps.rename
    fileOps.rename = () => { throw Object.assign(new Error('locked'), { code: 'EPERM' }) }
    setAppState('pending', '1')
    assert.throws(() => flushSave(), /locked/)
    assert.deepEqual([fs.readFileSync(file).equals(before), isDirty()], [true, true])
    fileOps.rename = rename
    flushSave()
    assert.deepEqual([isDirty(), fs.readFileSync(file).includes('pending')], [false, true])
    fs.writeFileSync(a, 'x')
    assert.throws(() => replaceFile(a, b, () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) }), /gone/)
  })

  console.log('\n[Cache pruning]')
  await test('cache entries long past their expiry, and those of old versions, go at start; fresh ones and settings stay', async () => {
    setAppState('recs_src_1', JSON.stringify({ at: Date.now() - 90 * 86_400_000, nodes: [] }))
    setAppState('franchise_2', JSON.stringify({ at: Date.now(), list: [] }))
    setAppState('episodes2_3', '{}'); setAppState('episodes3_4', 'broken')
    flushSave()
    await initDatabase(wasm, file)
    assert.deepEqual(['recs_src_1', 'franchise_2', 'episodes2_3', 'episodes3_4', 'profile'].map(k => getAppState(k) !== null), [false, true, false, false, true])
  })

  fs.rmSync(dir, { recursive: true, force: true })
  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
})()

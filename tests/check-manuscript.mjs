import { Miniflare } from 'miniflare'
import { readFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
import { workCommand } from '../db/works.mjs'
mkdirSync('.wrangler', { recursive: true })
const mf = new Miniflare({
  modules: true,
  compatibilityDate: '2026-01-01',
  script: 'export default {}',
  d1Persist: mkdtempSync('.wrangler/d-'),
  d1Databases: ['DB'],
})
try {
  const db = await mf.getD1Database('DB')
  const sql = readFileSync(new URL('../drizzle/0001_abnormal_garia.sql', import.meta.url), 'utf8')
  await db.batch(
    sql
      .split('--> statement-breakpoint')
      .filter((s) => s.trim())
      .map((s) => db.prepare(s)),
  )
  const { manuscriptCommand: cmd } = await import('../db/manuscript.mjs')
  const { id: work_id } = await workCommand(db, 'screen', 'create_work', {
    operation_id: crypto.randomUUID(),
    title: '検証',
  })
  let revision = 1
  const read = () => cmd(db, 'mcp', 'get_manuscript', { work_id })
  const args = () => ({ work_id, operation_id: crypto.randomUUID(), revision })
  async function write(name, input = {}, source = 'screen') {
    const result = await cmd(db, source, name, { ...args(), ...input })
    revision = result.revision
    return result.id
  }
  const c = await write('add_chapter', { title: '帰郷' })
  const s = await write('add_scene', { chapter_id: c, title: '駅', words: 100 })
  const b = await write('add_scene')
  assert.equal((await read()).net, 0)
  const a = { ...args(), id: s, date: '2026-12-20', patch: { words: 2500, draft_done: true } }
  await write('edit_scene', a, 'mcp')
  assert.equal((await cmd(db, 'screen', 'edit_scene', a)).replayed, true)
  await assert.rejects(
    cmd(db, 'mcp', 'edit_scene', { ...a, operation_id: crypto.randomUUID() }),
    /再読込/,
  )
  await write('edit_scene', { id: b, date: a.date, patch: { draft_done: true } })
  await write('edit_scene', { id: s, date: '2026-12-21', patch: { words: 2300 } })
  const r = await read()
  assert.deepEqual(
    [r.words, r.net, r.growth, r.days, r.events.length, r.done, r.prepared],
    [2300, 2200, 2400, 2, 4, 2, 0],
  )
  await write('reorder_item', { id: b, chapter_id: c, position: 1 })
  await write('edit_chapter', { id: c, patch: { description: '新しい章' } })
  await write('trash_item', { id: c })
  assert.deepEqual(
    (await read()).items.map((i) => i.id),
    [b, s],
  )
  await write('restore_item', { id: c })
  await write('reorder_item', { id: c, chapter_id: null, position: 3 })
  await write('trash_item', { id: s })
  assert.equal((await read()).words, 0)
  await write('restore_item', { id: s })
  assert.deepEqual((await read()).events, r.events)
  assert.deepEqual(
    (await read()).items.map((i) => i.id),
    [b, s, c],
  )
  const pair = await Promise.allSettled(
    [1, 2].map((words) =>
      cmd(db, 'screen', 'edit_scene', { ...args(), id: b, patch: { words }, date: a.date }),
    ),
  )
  assert.equal(pair.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal((await read()).events.length, 5)
  console.log('OK: manuscript, journal, ordering, restore, retry, concurrent update')
} finally {
  await mf.dispose()
}

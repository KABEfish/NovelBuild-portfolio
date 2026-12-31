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
  const cast = (filter = {}) => cmd(db, 'mcp', 'get_cast', { work_id, ...filter })
  const add = { ...args(), name: '澪', role: '主人公', scene_ids: [b, s] }
  const p = await write('add_character', add)
  assert.equal((await cmd(db, 'mcp', 'add_character', add)).replayed, true)
  const q = await write('add_character', { name: '澪' }, 'mcp')
  const scenes = async () => (await cast({ character_id: p })).scenes.map((r) => r.id)
  assert.deepEqual(await scenes(), [s, b])
  await write('reorder_item', { id: b, chapter_id: null, position: 1 })
  assert.deepEqual(await scenes(), [b, s])
  await write('edit_character', { id: p, patch: { name: '美緒', aliases: 'ミオ' } }, 'mcp')
  assert.deepEqual(await scenes(), [b, s])
  await write('set_scene_cast', { id: s, character_ids: [q] })
  assert.deepEqual(await scenes(), [b])
  assert.deepEqual(
    (await cast({ scene_id: s })).characters.map((r) => r.id),
    [q],
  )
  await assert.rejects(write('set_scene_cast', { id: s, character_ids: [q, q] }))
  await assert.rejects(write('add_character', { name: '  ' }))
  const other = await workCommand(db, 'screen', 'create_work', {
    operation_id: crypto.randomUUID(),
    title: '別作品',
  })
  const foreign = await cmd(db, 'mcp', 'add_scene', { ...args(), work_id: other.id, revision: 1 })
  await assert.rejects(write('edit_character', { id: q, scene_ids: [foreign.id] }), /別作品/)
  await write('trash_character', { id: q })
  await write('set_scene_cast', { id: s, character_ids: [p] })
  await write('restore_character', { id: q })
  assert.equal((await cast({ scene_id: s })).characters.length, 2)
  await write('trash_item', { id: s })
  await write('edit_character', { id: p, scene_ids: [] })
  await write('restore_item', { id: s })
  assert.deepEqual(await scenes(), [s])
  assert.equal((await read()).events.length, 0)
  console.log('OK: cast, order, two-way lookup, rename, isolation, restore, replay')
} finally {
  await mf.dispose()
}

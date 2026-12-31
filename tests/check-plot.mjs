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

  const plot = (level) => cmd(db, 'mcp', 'get_plot', { work_id, level })
  const toggle = async (enabled) => {
    const res = await workCommand(db, 'screen', 'update_work', {
      id: work_id,
      revision,
      operation_id: crypto.randomUUID(),
      patch: { beats_enabled: enabled },
    })
    revision = res.revision
  }
  await write('set_scene_plot', { id: s, steps: [{ body: '手紙' }, { body: '決断' }] })
  await assert.rejects(write('set_scene_plot', { id: s, beats: [5] }), /ON/)
  await toggle(true)
  await write('set_beat_heading', { number: 6, heading: '旅立ち' }, 'mcp')
  const original = (await plot('steps')).items[1].steps
  const args1 = { ...args(), id: s, steps: original.toReversed(), beats: [5, 6] }
  await write('set_scene_plot', args1, 'mcp')
  assert.equal((await cmd(db, 'screen', 'set_scene_plot', args1)).replayed, true)
  await assert.rejects(write('set_scene_plot', { id: s, beats: [5, 7] }), /連続/)
  await assert.rejects(write('set_scene_plot', { id: b, steps: original }), /展開ID/)
  const compact = await plot('chapters')
  assert.deepEqual(
    compact.items.map((r) => r.id),
    [c, b],
  )
  assert.deepEqual(compact.items[0].acts, [1, 2])
  assert.equal((await plot('scenes')).items[1].steps, undefined)
  const full = await plot('steps')
  assert.deepEqual(full.items[1].steps, original.toReversed())
  assert.equal(full.catalog[5].heading, '旅立ち')
  await toggle(false)
  assert.equal((await plot('steps')).items[1].beats, undefined)
  await toggle(true)
  assert.deepEqual((await plot('steps')).items, full.items)
  await write('set_scene_plot', { id: s, beats: [], steps: [{ ...original[0], body: '改稿' }] })
  await write('set_scene_plot', { id: s, beats: [5, 6] })
  await write('trash_item', { id: s })
  await write('restore_item', { id: s })
  const restored = (await plot('steps')).items[1]
  assert.deepEqual(restored.beats, [5, 6])
  assert.deepEqual(restored.steps, [{ ...original[0], body: '改稿' }])
  assert.equal((await read()).net, 0)
  console.log('OK: 3 levels, steps, acts, validation, MCP, replay, toggle, restore')
} finally {
  await mf.dispose()
}

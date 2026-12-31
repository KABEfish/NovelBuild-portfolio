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
  const get = () => workCommand(db, 'mcp', 'get_home', { id: work_id })
  const save = async (patch) => {
    const res = await workCommand(db, 'screen', 'update_work', {
      id: work_id,
      revision,
      operation_id: crypto.randomUUID(),
      patch,
    })
    revision = res.revision
  }
  await save({
    settings: { series: '帰郷', tags: ['駅', '駅'], notion: 'https://www.notion.so/example' },
    active: true,
    goal: 2000,
    deadline: '2027-03-31',
    draft_target_on: '2027-02-28',
  })
  await write('edit_scene', {
    id: s,
    date: '2026-12-23',
    patch: { prepared: true, draft_done: true, words: 1800 },
  })
  await save({ settings: { genre: '小説' } })
  const h = await get()
  assert.equal(h.work.settings.series, '帰郷')
  assert.equal(h.work.settings.tags.length, 1)
  assert.deepEqual([h.total, h.prepared, h.done, h.words, h.done_chapters], [2, 1, 1, 1800, 1])
  await save({ stage: '完成', completed_on: '2026-12-30' })
  assert.equal((await get()).work.active, false)
  await save({ stage: '推敲中' })
  assert.equal((await get()).work.completed_on, '2026-12-30')
  await assert.rejects(save({ settings: { notion: 'javascript:alert(1)' } }))
  console.log('OK home totals, settings, completion and reopening')
} finally {
  await mf.dispose()
}

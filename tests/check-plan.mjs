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
  const get = () => cmd(db, 'mcp', 'get_plan', { work_id })
  const today = (await get()).today
  const day = (n) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10)
  const ids = []
  for (let i = 0; i < 7; i++) ids.push(await write('add_scene', { title: '駅' + i }))
  await write('generate_weeks', { start_on: day(-7), end_on: day(11) }, 'mcp')
  let p = await get()
  assert.deepEqual(
    p.weeks.map((g) => g.rows.length),
    [3, 2, 2],
  )
  const [from, dest, next] = p.weeks
  assert.equal(next.end_on, day(11))
  assert.equal(from.final, true)
  await write('save_task', {
    phase_id: p.phases[1].id,
    title: '確認',
    due_on: null,
    done_on: today,
  })
  const edit = (i, date, patch) => write('edit_scene', { id: ids[i], date, patch })
  await edit(0, day(-1), { words: 3200 })
  await edit(1, day(-1), { draft_done: true })
  const carry = { ...args(), from_id: from.id, group_id: dest.id, scene_ids: [ids[0], ids[2]] }
  await write('carry_scenes', carry, 'mcp')
  assert.equal((await cmd(db, 'screen', 'carry_scenes', carry)).replayed, true)
  await edit(0, today, { words: 3700 })
  await edit(0, day(-1), { draft_done: true })
  await edit(2, today, { draft_done: true })
  p = await get()
  assert.deepEqual(
    p.weeks.map((g) => [g.done, g.rows.length]),
    [
      [2, 3],
      [1, 3],
      [0, 2],
    ],
  )
  assert.equal(p.days[0].net, 500)
  assert.equal(p.baseline.method, 'auto')
  assert.equal(p.baseline.weeks[1].count, 2)
  assert.equal(p.done, 3)
  const activity_id = p.activities.find((e) => e.scene_id === ids[0] && e.kind === 'draft_done').id
  await write('correct_activity_date', { activity_id, date: today })
  assert.deepEqual(
    (await get()).weeks.map((g) => [g.done, g.rows.length]),
    [
      [1, 3],
      [2, 4],
      [0, 2],
    ],
  )
  await write('correct_activity_date', { activity_id, date: day(-1) })
  assert.deepEqual(
    (await get()).weeks.map((g) => [g.done, g.rows.length]),
    [
      [2, 3],
      [1, 3],
      [0, 2],
    ],
  )
  await assert.rejects(write('generate_weeks', { start_on: today, end_on: day(7) }))
  await write('add_scene', { title: '追加' })
  const re = { group_ids: [next.id], mode: 'fill', preview: true }
  const prev = await cmd(db, 'mcp', 'redistribute', { ...args(), ...re })
  assert.equal(prev.diff.length, 1)
  assert.equal((await get()).unassigned.length, 1)
  await write('redistribute', { ...re, preview: false })
  assert.equal((await get()).unassigned.length, 0)
  const second = await workCommand(db, 'screen', 'create_work', {
    operation_id: crypto.randomUUID(),
    title: '短編',
  })
  const run2 = async (name, input = {}) => {
    const rev = (await workCommand(db, 'screen', 'get_work', { id: second.id })).revision
    return cmd(db, 'screen', name, {
      work_id: second.id,
      ...(name === 'get_plan' ? {} : { revision: rev, operation_id: crypto.randomUUID() }),
      ...input,
    })
  }
  const alone = await run2('add_scene', { title: '単独' })
  await run2('add_chapter', { title: '空' })
  await run2('generate_weeks', { start_on: day(-6), end_on: day(8) })
  let short = await run2('get_plan')
  assert.deepEqual(
    short.weeks.map((g) => g.rows.length),
    [1, 0, 0],
  )
  assert.equal(short.weeks[0].final, false)
  assert.equal(short.weeks[2].end_on, day(8))
  await run2('save_group', {
    group_id: short.weeks[1].id,
    title: '重複',
    start_on: today,
    end_on: day(4),
  })
  await run2('confirm_plan')
  await run2('confirm_plan', { cancel: true })
  await run2('confirm_plan')
  await run2('edit_scene', { id: alone.id, patch: { prepared: true }, date: today })
  await run2('edit_scene', { id: alone.id, patch: { draft_done: true }, date: today })
  await run2('finish_draft', { date: today })
  await run2('add_scene', { title: '追記' })
  short = await run2('get_plan')
  assert.equal(short.work.draft_completed_on, today)
  assert.equal(short.days.length, 1)
  assert.equal(short.baseline.method, 'manual')
  assert.equal(short.unassigned.length, 1)
  assert.deepEqual(
    short.weeks.map((g) => g.done),
    [1, 0, 0],
  )
  await assert.rejects(run2('confirm_plan', { cancel: true }))
  console.log('OK: partial and empty weeks, overlap, end day, manual baseline, completion')
  console.log('OK: 3/2/2, baseline, late completion, carry, +500, redistribution')
} finally {
  await mf.dispose()
}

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
  const kpi = (date, extra = {}) => cmd(db, 'mcp', 'get_kpi', { date, ...extra })
  const s = await write('add_scene', { title: '帰郷', words: 100 })
  const edit = (date, words) => write('edit_scene', { id: s, patch: { words }, date })
  await edit('2024-02-29', 300)
  await edit('2024-03-01', 550)
  await edit('2024-03-03', 500)
  await edit('2024-03-30', 700)
  await write('edit_scene', { id: s, patch: { draft_done: true }, date: '2024-03-31' })
  const note = { ...args(), body: '資料を5000字読んだ', date: '2024-03-03', category: '資料調査' }
  const id = await write('add_journal', note, 'mcp')
  assert.equal((await cmd(db, 'screen', 'add_journal', note)).replayed, true)
  const other = await workCommand(db, 'mcp', 'create_work', {
    operation_id: crypto.randomUUID(),
    title: '別作品',
    active: true,
  })
  const otherId = other.id
  const otherS = await cmd(db, 'screen', 'add_scene', { ...args(), work_id: otherId, revision: 1 })
  await cmd(db, 'mcp', 'edit_scene', {
    ...args(),
    work_id: otherId,
    revision: 2,
    id: otherS.id,
    patch: { words: 100 },
    date: '2024-03-03',
  })
  const r = await kpi('2024-03-31')
  assert.deepEqual(
    [r.month.net, r.month.growth, r.month.drafts, r.month.days, r.month.count],
    [500, 550, 1, 4, 6],
  )
  assert.equal(r.monthly.current.to, '2024-03-29')
  assert.equal(r.monthly.previous.net, 200)
  assert.equal(r.monthly.change.net, 100)
  const dash = await kpi('2024-03-31', { summary_only: true })
  assert.deepEqual(dash.month, r.month)
  assert.deepEqual(dash.week, r.week)
  assert.deepEqual(dash.activity_dates.sort(), ['2024-03-30', '2024-03-31'])
  assert.equal(dash.journal, undefined)
  assert.equal(r.calendar.length, 4)
  assert.equal(r.weekly.change.net, 200)
  assert.equal((await kpi('2024-03-31', { work_id })).month.net, 400)
  assert.equal((await kpi('2024-03-31', { active_only: true })).month.net, 100)
  const m = await kpi('2024-03-03')
  assert.equal(m.week.net, 500)
  assert.equal(m.week.from, '2024-02-26')
  assert.equal(m.weekly.previous.net, 0)
  assert.equal(m.weekly.change.net, 500)
  await write('edit_journal', { activity_id: id, patch: { date: '2024-04-01', body: '調査' } })
  assert.equal((await kpi('2024-04-01')).day.days, 1)
  await write('remove_journal', { activity_id: id })
  assert.equal((await kpi('2024-04-01')).day.days, 0)
  await assert.rejects(write('remove_journal', { activity_id: r.journal[0].id }))
  await assert.rejects(write('add_journal', { body: '  ' }))
  await assert.rejects(write('add_journal', { body: '不正', scene_id: otherS.id }))
  await workCommand(db, 'screen', 'archive_work', {
    id: otherId,
    revision: 3,
    operation_id: crypto.randomUUID(),
  })
  assert.equal((await kpi('2024-03-31')).month.net, 500)
  await workCommand(db, 'screen', 'trash_work', {
    id: otherId,
    revision: 4,
    operation_id: crypto.randomUUID(),
  })
  assert.equal((await kpi('2024-03-31')).month.net, 400)
  assert.equal((await kpi('2025-01-01')).monthly.previous.from, '2024-12-01')
  console.log('OK: daily, weekly, leap month, calendar, journal, retry, isolation, archive')
} finally {
  await mf.dispose()
}

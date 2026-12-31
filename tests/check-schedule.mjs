import { Miniflare } from 'miniflare'
import { readFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import assert from 'node:assert/strict'
import { workCommand } from '../db/works.mjs'
// WindowsでSQLiteの保存先が長くなりすぎないよう、ほかのテストと同じ短い一時名を使う。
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

  const args = () => ({ work_id, operation_id: crypto.randomUUID(), revision })
  async function write(name, input = {}, source = 'screen') {
    const result = await cmd(db, source, name, { ...args(), ...input })
    revision = result.revision
    return result.id
  }
  const get = () => cmd(db, 'mcp', 'get_plan', { work_id })
  const today = (await get()).today
  const day = (n) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10)
  await write('generate_weeks', { start_on: day(1), end_on: day(14) })
  const [prep, draft, rev, last] = (await get()).phases
  for (const [p, a, b] of [
    [rev, 15, 35],
    [last, 36, 45],
  ])
    await write('save_phase', { title: p.title, phase_id: p.id, start_on: day(a), end_on: day(b) })
  await write('save_task', { phase_id: rev.id, title: '照合', due_on: day(15), done_on: null })
  await write('confirm_plan', { cancel: false })
  const old = await get()
  const op = { type: 'phase', id: draft.id, end_on: day(21), follow: 'fit', move_tasks: true }
  const request = { ...args(), operations: [{ type: 'deadline', date: day(45) }, op] }
  const run = (a, source = 'mcp') => cmd(db, source, 'adjust_schedule', a)
  const preview = (operations) => run({ ...request, operations, preview: true })
  await assert.rejects(preview([op]), /締切/)
  await assert.rejects(preview([request.operations[0], { ...op, end_on: day(44) }]), /不足/)
  await assert.rejects(preview([{ ...op, id: crypto.randomUUID() }]), /対象/)
  // 残り2日に対して後続2工程なら、各工程にちょうど1日ずつ割り当てられる。
  const minimum = await preview([request.operations[0], { ...op, end_on: day(43) }])
  for (const [id, n] of [
    [rev.id, 44],
    [last.id, 45],
  ]) {
    assert.deepEqual(minimum.diff.find((x) => x.id === id).after, [day(n), day(n)])
  }
  const shift = await preview([{ ...op, follow: 'shift' }])
  assert.equal(shift.diff.find((x) => x.id === last.id).after[1], day(52))
  const { token } = await preview(request.operations)
  assert.equal((await get()).work.revision, revision)
  await assert.rejects(run({ ...request, preview: false, confirm: 'bad' }))
  await assert.rejects(
    run({
      ...request,
      operations: [request.operations[0], { ...op, end_on: day(22) }],
      preview: false,
      confirm: token,
    }),
    /再確認/,
  )
  assert.deepEqual(await get(), old)
  const apply = { ...request, preview: false, confirm: token }
  const result = await run(apply)
  assert.equal((await run(apply)).replayed, true)
  await assert.rejects(run({ ...apply, operation_id: crypto.randomUUID() }), /更新/)
  revision = result.revision
  const v = await get()
  assert.equal(v.work.draft_target_on, day(21))
  assert.equal(v.phases[2].end_on, day(37))
  assert.equal(v.phases[3].start_on, day(38))
  assert.equal(v.phases[3].end_on, day(45))
  assert.equal(v.tasks[0].due_on, day(22))
  assert.deepEqual(v.baseline, old.baseline)
  const { historyCommand } = await import('../db/history.mjs')
  const h = await historyCommand(db, 'screen', 'get_history', { work_id })
  assert.equal(h.changes[0].source, 'mcp')
  await historyCommand(db, 'screen', 'undo_latest', { ...args(), change_id: h.undo_id })
  const undone = await get()
  assert.equal(undone.work.deadline, old.work.deadline)
  assert.equal(undone.work.draft_target_on, day(14))
  assert.equal(undone.tasks[0].due_on, day(15))
  assert.deepEqual(
    undone.phases.map((p) => p.end_on),
    old.phases.map((p) => p.end_on),
  )
  console.log('OK schedule preview, fit, shift, conflict, replay, baseline, undo')
} finally {
  await mf.dispose()
}

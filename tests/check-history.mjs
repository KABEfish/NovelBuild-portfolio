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
  const { historyCommand: run } = await import('../db/history.mjs')
  const hist = () => run(db, 'screen', 'get_history', { work_id })
  async function undo() {
    const change_id = (await hist()).undo_id
    assert.ok(change_id)
    const a = { ...args(), change_id }
    revision = (await run(db, 'mcp', 'undo_latest', a)).revision
    assert.equal((await run(db, 'screen', 'undo_latest', a)).replayed, true)
  }
  await write('trash_item', { id: c })
  await undo()
  assert.equal((await read()).items[1].chapter_id, c)
  await write('generate_weeks', { start_on: '2026-12-01', end_on: '2026-12-28' })
  const edit = { id: s, patch: { words: 900, draft_done: true }, date: '2026-12-15' }
  await write('edit_scene', edit, 'mcp')
  assert.equal((await hist()).changes[0].source, 'mcp')
  await undo()
  assert.equal((await read()).net, 0)
  assert.equal((await read()).words, 100)
  const plan = () => cmd(db, 'screen', 'get_plan', { work_id })
  assert.equal((await plan()).baseline, null)
  await write('edit_scene', edit, 'mcp')
  const person = await write('add_character', { name: '澪', scene_ids: [s] })
  await write('edit_character', { id: person, patch: { name: '美緒', role: '主人公' } })
  const change_id = (await hist()).undo_id
  await write('edit_character', { id: person, patch: { role: '駅員' } })
  const field = { ...args(), change_id, table: 'characters', row_id: person }
  await assert.rejects(run(db, 'mcp', 'restore_field', { ...field, field: 'role' }), /後続/)
  await assert.rejects(run(db, 'screen', 'undo_latest', { ...args(), change_id }), /直前/)
  revision = (await run(db, 'screen', 'restore_field', { ...field, field: 'name' })).revision
  const cast = await cmd(db, 'screen', 'get_cast', { work_id })
  assert.equal(cast.characters[0].name, '澪')
  assert.equal(cast.characters[0].role, '駅員')
  await write('trash_item', { id: b })
  const backup = await run(db, 'screen', 'export_backup', { work_id })
  const json = JSON.stringify(backup)
  const preview = await run(db, 'mcp', 'import_backup', { json })
  const restore = { json, confirm: preview.checksum, operation_id: crypto.randomUUID() }
  const copy = await run(db, 'screen', 'import_backup', restore)
  assert.notEqual(copy.id, work_id)
  assert.equal((await run(db, 'screen', 'import_backup', restore)).replayed, true)
  const restored = await cmd(db, 'mcp', 'get_manuscript', { work_id: copy.id })
  assert.equal(restored.trash.length, 1)
  assert.equal(restored.net, 800)
  assert.equal(restored.cast.characters[0].scene_ids[0], restored.items[1].id)
  assert.notEqual(restored.items[1].id, s)
  assert.equal((await cmd(db, 'mcp', 'get_plan', { work_id: copy.id })).weeks.length, 4)
  assert.equal((await read()).work.revision, revision)
  await assert.rejects(run(db, 'screen', 'import_backup', { json: json.replace('駅員', '変更') }))
  assert.equal((await db.prepare('PRAGMA foreign_key_check').all()).results.length, 0)
  const count = async () => (await db.prepare('SELECT count(*) n FROM works').first()).n
  const n = await count()
  await assert.rejects(
    run(db, 'mcp', 'import_backup', {
      ...restore,
      operation_id: crypto.randomUUID(),
      json: json.slice(0, -20),
    }),
  )
  assert.equal(await count(), n)
  const today = (await plan()).today
  await write('save_group', { title: '後続週', start_on: today, end_on: today })
  await write('restore_item', { id: b })
  const weeks = (await plan()).weeks
  if (weeks[0].final) {
    const late = await write('add_scene', { title: '新規' })
    await write('assign_scenes', { group_id: weeks.at(-1).id, scene_ids: [late] })
    await undo()
    assert.ok((await plan()).unassigned.some((s) => s.id === late))
  }
  const third = await workCommand(db, 'screen', 'create_work', {
    operation_id: crypto.randomUUID(),
    title: '持ち越し',
  })
  const view = () => cmd(db, 'screen', 'get_plan', { work_id: third.id })
  const send = async (name, args) =>
    cmd(db, 'screen', name, {
      work_id: third.id,
      revision: (await view()).work.revision,
      operation_id: crypto.randomUUID(),
      ...args,
    })
  const sc = await send('add_scene', { title: '未完了' })
  const past = new Date(Date.parse(today) - 7 * 86400000).toISOString().slice(0, 10)
  await send('generate_weeks', { start_on: past, end_on: today })
  const [oldWeek, newWeek] = (await view()).weeks
  await send('carry_scenes', { from_id: oldWeek.id, group_id: newWeek.id, scene_ids: [sc.id] })
  const h = await run(db, 'mcp', 'get_history', { work_id: third.id })
  await run(db, 'mcp', 'undo_latest', {
    work_id: third.id,
    revision: h.work.revision,
    operation_id: crypto.randomUUID(),
    change_id: h.undo_id,
  })
  assert.deepEqual(
    (await view()).weeks.map((g) => g.rows.length),
    [1, 0],
  )
  assert.equal((await view()).weeks[0].rows[0].closed, false)
  console.log('OK: malformed backup, assignment and carry undo')
  console.log('OK: linked undo, field conflict, source, backup, copy, replay, integrity')
} finally {
  await mf.dispose()
}

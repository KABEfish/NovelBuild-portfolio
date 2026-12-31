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
  const screen = (name, args = {}) => workCommand(db, 'screen', name, args)
  const gpt = (name, args = {}) => workCommand(db, 'mcp', name, args)
  const create = { operation_id: crypto.randomUUID(), title: '霧の終着駅', active: true }
  const w = await screen('create_work', create)
  const id = w.id
  assert.deepEqual(w, await gpt('get_work', { id }))
  assert.equal((await gpt('create_work', create)).replayed, true)
  assert.equal((await screen('list_works')).length, 1)
  await assert.rejects(gpt('create_work', { ...create, title: '別' }), /操作ID/)
  const args = (revision) => ({ id, revision, operation_id: crypto.randomUUID() })
  const patch = { ...args(1), patch: { stage: '完成', completed_on: '2026-12-30' } }
  const done = await gpt('update_work', patch)
  assert.equal(done.active, false)
  await assert.rejects(screen('update_work', { ...args(1), patch: { title: '競合' } }), /再取得/)
  const pair = await Promise.allSettled(
    ['一', '二'].map((memo) =>
      screen('update_work', { ...args(2), patch: { memo, stage: '推敲中' } }),
    ),
  )
  assert.equal(pair.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal((await screen('get_work', { id })).completed_on, '2026-12-30')
  await gpt('archive_work', args(3))
  await screen('trash_work', args(4))
  assert.equal((await gpt('list_works', { view: 'trash' })).length, 1)
  await assert.rejects(gpt('update_work', { ...args(5), patch: { title: '不可' } }))
  await gpt('restore_work', args(5))
  assert.equal((await screen('list_works', { view: 'archive' })).length, 1)
  await screen('unarchive_work', args(6))
  assert.equal((await gpt('list_works'))[0].active, false)
  assert.equal((await screen('update_work', patch)).replayed, true)
  await assert.rejects(screen('create_work', { ...create, title: '　' }))
  assert.equal((await db.prepare('SELECT count(*) n FROM changes').first()).n, 7)
  console.log('OK: D1 screen/MCP CRUD, concurrency, replay, history and restoration')
} finally {
  await mf.dispose()
}

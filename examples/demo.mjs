import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { Miniflare } from 'miniflare'
import { POST as mcp } from '../app/mcp/route.js'
import { POST as screen } from '../app/api/scene/route.js'

// HTTPサーバーを起動せず、2つの入口にローカルのRequestを渡す。
mkdirSync('.wrangler', { recursive: true })
const mf = new Miniflare({
  modules: true,
  compatibilityDate: '2026-01-01',
  script: 'export default {}',
  d1Persist: mkdtempSync('.wrangler/d-'),
  d1Databases: ['DB'],
})
try {
  const DB = await mf.getD1Database('DB')
  const sql = readFileSync(new URL('../drizzle/0001_abnormal_garia.sql', import.meta.url), 'utf8')
  await DB.batch(
    sql
      .split('--> statement-breakpoint')
      .filter((s) => s.trim())
      .map((s) => DB.prepare(s)),
  )
  async function rpc(path, method, params) {
    const handler = path === '/mcp' ? mcp : screen
    const req = new Request('https://demo.invalid' + path, {
      method: 'POST',
      body: JSON.stringify({ id: randomUUID(), jsonrpc: '2.0', method, params }),
    })
    const { result, error } = await (await handler(req, { DB })).json()
    assert.ifError(error)
    return result
  }
  const call = (path) => async (name, args) => {
    const result = await rpc(path, 'tools/call', { name, arguments: args })
    const text = result.content[0].text
    if (result.isError) throw Error(name + ' ' + text)
    return JSON.parse(text)
  }
  const ui = call('/api/scene'),
    chat = call('/mcp')
  const tools = (await rpc('/mcp', 'tools/list', {})).tools
  // 公開版は本人用の52件からアイデア・メモの3件を除く。重複登録も検出する。
  assert.equal(tools.length, 49)
  assert.equal(new Set(tools.map((t) => t.name)).size, tools.length)
  console.log('MCP ツール数', tools.length)

  // 公開サンプルの文字数と完了状態だけを再現する。日付は実行日基準。
  const book = await ui('create_work', {
    operation_id: randomUUID(),
    title: 'サンプル｜夜明けの郵便局',
  })
  const work_id = book.id
  let revision = book.revision
  const args = () => ({ operation_id: randomUUID(), work_id, revision })
  async function write(name, fields) {
    const res = await ui(name, { ...args(), ...fields })
    revision = res.revision
    return res.id
  }
  const today = (await ui('get_plan', { work_id })).today
  const day = (n) => new Date(Date.parse(today) + n * 86400000).toISOString().slice(0, 10)
  const titles = [
    '午前五時の窓口',
    '未来の消印',
    '差出人を探して',
    '水底の番地',
    '返事のない家',
    '白紙の十年',
    '夜明け前の決断',
    '最後の配達',
  ]
  for (const [i, title] of titles.entries()) {
    await write('add_scene', { title, words: [3200, 1800, 2100][i] ?? 0, draft_done: i < 2 })
  }
  await write('generate_weeks', { start_on: day(-7), end_on: day(23) })
  if (process.argv.includes('--gantt')) {
    const { demoGantt } = await import('./demo-gantt.mjs')
    await demoGantt({ ui, chat, args, write, day, work_id })
  } else {
    const before = await chat('get_manuscript', { work_id })
    const target = before.items.find((s) => s.title === '差出人を探して')
    assert.equal(target.words, 2100)
    const states = []
    async function measure(label) {
      const m = await ui('get_manuscript', { work_id })
      const week = (await ui('get_plan', { work_id })).weeks[1]
      const row = {
        label,
        words: m.words,
        done: m.done,
        weekDone: week.done,
        weekTotal: week.rows.length,
        net: m.net,
      }
      states.push(row)
      return [row.words, row.done, row.weekDone, row.weekTotal, row.net]
    }
    const initial = await measure('更新前')
    assert.deepEqual(initial, [7100, 2, 0, 2, 0])
    const edit = { ...args(), id: target.id, date: today, patch: { words: 3500, draft_done: true } }
    const changed = await chat('edit_scene', edit)
    revision = changed.revision
    assert.deepEqual(await measure('更新後'), [8500, 3, 1, 2, 1400])
    // 同じ操作の再送と、古い画面からの別の書き込みを区別する。
    assert.equal((await chat('edit_scene', edit)).replayed, true)
    await assert.rejects(ui('edit_scene', { ...edit, operation_id: randomUUID() }), /再読込/)
    const history = await ui('get_history', { work_id })
    assert.equal(history.undo_id, edit.operation_id)
    assert.equal(history.changes[0].source, 'mcp')
    await ui('undo_latest', { ...args(), change_id: history.undo_id })
    assert.deepEqual(await measure('取り消し後'), initial)
    console.table(states)
    console.log('再送の重複防止、古い版の拒否、操作元、取り消しを確認しました。')
  }
} finally {
  await mf.dispose()
}

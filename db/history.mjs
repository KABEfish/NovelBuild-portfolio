import { z } from 'zod/v4'
import { WorkError } from './works.mjs'
import { columns } from './columns.mjs'
import { order } from './capture.mjs'
import { exportBackup, restoreBackup } from './backup.mjs'
const key = z.string().regex(/^[-_a-zA-Z0-9]{8,100}$/)
const base = { work_id: key }
const write = { ...base, revision: z.number().int().positive(), operation_id: key, change_id: key }
const defs = {
  get_history: [
    '作品の変更履歴。画面・MCPの区別、変更前後、直前操作の取消可否を確認',
    { ...base, query: z.string().optional(), source: z.enum(['screen', 'mcp']).optional() },
  ],
  get_trash: ['作品内の削除済み章・シーン・人物と復元先の候補を取得', base],
  undo_latest: ['本人確認後に直前操作と連動変更を一括取消。change_idはget_historyの先頭ID', write],
  restore_field: [
    '既存の後続編集を保護して過去の説明・名前など1項目を戻す',
    { ...write, table: z.string(), row_id: key, field: z.string() },
  ],
  export_backup: [
    '本人が必要とした場合のみ作品全体のJSONバックアップを取得。履歴とゴミ箱も含む',
    base,
  ],
  import_backup: [
    'JSONを検証して件数を表示。本人確認後にconfirmにchecksumを渡すと別作品として復元',
    { json: z.string(), confirm: z.string().optional(), operation_id: key.optional() },
  ],
}
export const historyTools = Object.entries(defs).map(([name, [description, shape]]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(z.strictObject(shape)),
}))
const fail = (m) => {
  throw new WorkError(m)
}
const editable = {
  works: ['title', 'memo', 'logline', 'deadline_title'],
  characters: ['name', 'reading', 'aliases', 'role', 'profile', 'memo'],
  chapters: ['title', 'description'],
  scenes: ['title', 'synopsis', 'memo'],
  scene_steps: ['body'],
  beats: ['heading'],
}
const omit = ['revision', 'updated_at', 'created_at', 'work_id', 'id']
const workActions = [
  'create_work',
  'update_work',
  'trash_work',
  'restore_work',
  'archive_work',
  'unarchive_work',
]
function pairs(row) {
  const before = JSON.parse(row.before_json ?? 'null'),
    after = JSON.parse(row.after_json ?? 'null')
  if (workActions.includes(row.action) && after?.work) {
    const raw = (w) =>
      w && {
        ...w,
        active: +w.active,
        beats_enabled: +w.beats_enabled,
        settings: JSON.stringify(w.settings),
      }
    return { works: [{ before: raw(before), after: raw(after.work) }] }
  }
  return before?.delta
}
function describe(row) {
  const delta = pairs(row),
    diff = []
  for (const table of order) {
    for (const pair of delta?.[table] ?? []) {
      const { before, after } = pair
      for (const field of columns[table]) {
        if (omit.includes(field) || (before?.[field] ?? null) === (after?.[field] ?? null)) continue
        diff.push({
          table,
          id: (after ?? before).id,
          field,
          before: before?.[field] ?? null,
          after: after?.[field] ?? null,
          editable: !!(before && after && editable[table]?.includes(field)),
        })
      }
    }
  }
  const info = JSON.parse(row.after_json ?? 'null')
  return {
    id: row.id,
    action: row.action,
    source: row.source,
    created_at: row.created_at,
    undo_of: row.undo_of,
    revision: info?.result?.revision ?? info?.work?.revision,
    diff,
    legacy: delta ? undefined : { before: JSON.parse(row.before_json ?? 'null'), after: info },
  }
}
export async function historyCommand(db, source, name, input) {
  const parsed = z.strictObject(defs[name][1]).safeParse(input)
  if (!parsed.success) fail('入力項目を確認してください')
  const a = parsed.data,
    w = a.work_id
  const q = (sql, ...args) => db.prepare(sql).bind(...args)
  if (name === 'export_backup') return exportBackup(db, q, w)
  if (name === 'import_backup') return restoreBackup(db, q, a, source)
  const [book, history] = await db.batch([
    q('SELECT id,title,revision,deleted_at FROM works WHERE id=?', w),
    q('SELECT * FROM changes WHERE work_id=? ORDER BY rowid DESC', w),
  ])
  const work = book.results[0],
    rows = history.results
  if (!work) fail('作品が見つかりません')
  if (name === 'get_trash') {
    const [chapters, scenes, people] = await db.batch([
      q('SELECT id,title,deleted_at,position FROM chapters WHERE work_id=? ORDER BY position', w),
      q(
        'SELECT id,title,chapter_id,position,deleted_at,words,prepared,draft_done FROM scenes WHERE work_id=? ORDER BY position',
        w,
      ),
      q('SELECT id,name,deleted_at FROM characters WHERE work_id=? AND deleted_at IS NOT NULL', w),
    ])
    return { work, chapters: chapters.results, scenes: scenes.results, people: people.results }
  }
  const latest = rows[0],
    boundary = rows.findIndex((r) => r.action === 'import_copy')
  const undoable =
    latest &&
    !!pairs(latest) &&
    latest.action !== 'undo_latest' &&
    describe(latest).revision === work.revision
  if (name === 'get_history') {
    const changes = rows
      .map((row, i) => {
        const result = describe(row)
        if ((boundary >= 0 && i >= boundary) || work.deleted_at)
          for (const field of result.diff) field.editable = false
        return result
      })
      .filter(
        (r) =>
          (!a.source || r.source === a.source) &&
          (!a.query || JSON.stringify(r).toLowerCase().includes(a.query.toLowerCase())),
      )
    return { work, changes, undo_id: undoable ? latest.id : null }
  }
  const replay = async () => {
    const old = await q('SELECT action,after_json FROM changes WHERE id=?', a.operation_id).first()
    if (!old) return null
    const saved = JSON.parse(old.after_json)
    if (old.action !== name || JSON.stringify(saved.request) !== JSON.stringify(a))
      fail('操作IDが使用済みです')
    return { ...saved.result, replayed: true }
  }
  const again = await replay()
  if (again) return again
  if (a.revision !== work.revision) fail('更新があります。再読込してください')
  const idx = rows.findIndex((r) => r.id === a.change_id)
  if (idx < 0 || (boundary >= 0 && idx >= boundary)) fail('この履歴は参照専用です')
  const original = rows[idx],
    delta = pairs(original),
    now = new Date().toISOString()
  const reversed = {},
    writes = []
  if (name === 'restore_field') {
    const t = a.table,
      k = a.field
    if (work.deleted_at || !Object.hasOwn(editable, t) || !editable[t].includes(k))
      fail('復元できない項目です')
    const pair = delta?.[t]?.find((p) => p.before && p.after?.id === a.row_id)
    if (!pair) fail('変更が見つかりません')
    const current = await q(
      'SELECT * FROM ' + t + ' WHERE id=? AND ' + (t === 'works' ? 'id' : 'work_id') + '=?',
      a.row_id,
      w,
    ).first()
    if (
      !current ||
      current.deleted_at ||
      current[k] !== pair.after[k] ||
      pair.before[k] === pair.after[k]
    )
      fail('後続の変更を保護しました。現在の値を確認してください')
    reversed[t] = [{ before: current, after: { ...current, [k]: pair.before[k] } }]
    writes.push(
      q(
        'UPDATE ' +
          t +
          ' SET ' +
          k +
          '=?' +
          (t === 'works' ? '' : ',revision=revision+1,updated_at=CURRENT_TIMESTAMP') +
          ' WHERE id=?',
        pair.before[k],
        a.row_id,
      ),
    )
  } else {
    if (idx !== 0 || !undoable) fail('直前の取り消し可能な操作を選んでください')
    // Remove newly inserted children before restoring their parents. The audit log stays intact.
    for (const t of order.toReversed()) {
      if (t === 'changes') continue
      for (const pair of (delta[t] ?? []).toReversed()) {
        const { before, after } = pair
        if (!after) fail('この操作は取り消せません')
        const list = (reversed[t] ??= [])
        if (!before) {
          if (t === 'works') {
            writes.push(q('UPDATE works SET deleted_at=? WHERE id=?', now, w))
            list.push({ before: after, after: { ...after, deleted_at: now } })
          } else {
            writes.push(q('DELETE FROM ' + t + ' WHERE id=? AND work_id=?', after.id, w))
            list.push({ before: after, after: null })
          }
        } else list.push({ before: after, after: before })
      }
    }
    for (const t of order) {
      if (t === 'changes') continue
      for (const pair of delta[t] ?? []) {
        if (!pair.before) continue
        const fields = columns[t].filter(
          (k) => !omit.includes(k) && pair.before[k] !== pair.after[k],
        )
        if (!fields.length) continue
        const bump = t === 'works' ? '' : ',revision=revision+1,updated_at=CURRENT_TIMESTAMP'
        writes.push(
          q(
            'UPDATE ' +
              t +
              ' SET ' +
              fields.map((k) => k + '=?').join(',') +
              bump +
              ' WHERE id=? AND ' +
              (t === 'works' ? 'id' : 'work_id') +
              '=?',
            ...fields.map((k) => pair.before[k]),
            pair.after.id,
            w,
          ),
        )
      }
    }
  }
  const result = { work_id: w, revision: a.revision + 1 }
  const guard = q(
    'INSERT INTO changes(id,work_id,source,action,before_json,after_json,undo_of,created_at) VALUES(?,(SELECT id FROM works WHERE id=? AND revision=?),?,?,?,?,?,?)',
    a.operation_id,
    w,
    a.revision,
    source,
    name,
    JSON.stringify({ delta: reversed }),
    JSON.stringify({ request: a, result }),
    a.change_id,
    now,
  )
  try {
    await db.batch([
      guard,
      ...writes,
      q('UPDATE works SET revision=revision+1,updated_at=? WHERE id=?', now, w),
    ])
  } catch {
    const retry = await replay()
    if (retry) return retry
    fail('変更できません。再読込してください')
  }
  return result
}

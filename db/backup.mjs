import { columns } from './columns.mjs'
import { order } from './capture.mjs'
import { WorkError } from './works.mjs'
const fail = (m) => {
  throw new WorkError(m)
}
const format = 'tsuzuri-1'
const jsonFields = ['settings', 'snapshot', 'baseline', 'details', 'before_json', 'after_json']
const ids = [
  'id',
  'work_id',
  'chapter_id',
  'scene_id',
  'character_id',
  'beat_id',
  'phase_id',
  'group_id',
  'operation_id',
  'previous_id',
  'undo_of',
]
async function checksum(tables) {
  const data = new TextEncoder().encode(JSON.stringify(tables))
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
}
export async function exportBackup(db, q, w) {
  const results = await db.batch(
    order.map((t) =>
      q(
        'SELECT * FROM ' + t + ' WHERE ' + (t === 'works' ? 'id' : 'work_id') + '=? ORDER BY rowid',
        w,
      ),
    ),
  )
  const tables = Object.fromEntries(order.map((t, i) => [t, results[i].results]))
  if (!tables.works.length) fail('作品が見つかりません')
  return { format, exported_at: new Date().toISOString(), tables, checksum: await checksum(tables) }
}
function validate(tables) {
  const invalid = () => fail('バックアップの項目または参照関係が不正です')
  if (!tables || Object.keys(tables).length !== order.length || tables.works?.length !== 1)
    invalid()
  const maps = {},
    work = tables.works[0]?.id
  const references = {
    chapter_id: 'chapters',
    scene_id: 'scenes',
    beat_id: 'beats',
    character_id: 'characters',
    phase_id: 'plan_phases',
    group_id: 'plan_groups',
    operation_id: 'changes',
    previous_id: 'plan_assignments',
    undo_of: 'changes',
  }
  for (const t of order) {
    if (!Array.isArray(tables[t])) invalid()
    const seen = (maps[t] = new Set())
    for (const r of tables[t]) {
      if (
        !r ||
        Object.keys(r).length !== columns[t].length ||
        columns[t].some((k) => !Object.hasOwn(r, k))
      )
        invalid()
      if (
        typeof r.id !== 'string' ||
        !/^[-_a-zA-Z0-9]{8,100}$/.test(r.id) ||
        seen.has(r.id) ||
        (t !== 'works' && r.work_id !== work)
      )
        invalid()
      if (!Number.isSafeInteger(r.revision) || r.revision < 1) invalid()
      for (const [k, v] of Object.entries(r)) {
        if (v === null) continue
        if (!['string', 'number'].includes(typeof v)) invalid()
        if (references[k] && !maps[references[k]]?.has(v)) invalid()
        if (jsonFields.includes(k)) {
          try {
            JSON.parse(v)
          } catch {
            invalid()
          }
        }
      }
      seen.add(r.id)
    }
  }
  if (typeof tables.works[0].title !== 'string' || !tables.works[0].title.trim()) invalid()
}
export async function restoreBackup(db, q, a, source) {
  let data
  try {
    data = JSON.parse(a.json)
  } catch {
    fail('JSONを読み込めません')
  }
  if (data?.format !== format || !data.tables || data.checksum !== (await checksum(data.tables)))
    fail('形式または整合性を確認できません。元のJSONを選んでください')
  const tables = data.tables
  validate(tables)
  const summary = {
    title: tables.works[0].title,
    scenes: tables.scenes.filter((r) => !r.deleted_at).length,
    characters: tables.characters.filter((r) => !r.deleted_at).length,
    activities: tables.activities.filter((r) => !r.deleted_at).length,
    changes: tables.changes.length,
    checksum: data.checksum,
  }
  if (!a.confirm) return summary
  if (a.confirm !== data.checksum || !a.operation_id) fail('プレビューをやり直してください')
  const replay = async () => {
    const old = await q(
      'SELECT work_id,action,after_json FROM changes WHERE id=?',
      a.operation_id,
    ).first()
    if (!old) return null
    if (old.action !== 'import_copy' || JSON.parse(old.after_json).checksum !== data.checksum)
      fail('操作IDが使用済みです')
    return { ...summary, id: old.work_id, replayed: true }
  }
  const existing = await replay()
  if (existing) return existing
  // Copy every entity to a new identity, never upsert into the original.
  const mapping = new Map()
  for (const t of order)
    for (const r of tables[t]) {
      if (mapping.has(r.id)) fail('識別子が重複しています')
      mapping.set(r.id, crypto.randomUUID())
    }
  const workId = mapping.get(tables.works[0].id)
  const remap = (key, v) => (ids.includes(key) && mapping.has(v) ? mapping.get(v) : v)
  const writes = []
  for (const t of order) {
    const cols = columns[t]
    const sql =
      'INSERT INTO ' +
      t +
      ' (' +
      cols.join(',') +
      ') SELECT ' +
      cols.map((k) => "json_extract(value,'$." + k + "')").join(',') +
      ' FROM json_each(?) ORDER BY CAST(key AS INTEGER)'
    const rows = tables[t].map((r) => {
      const copy = { ...r }
      for (const k of cols) {
        if (jsonFields.includes(k) && r[k] != null) {
          const parsed = JSON.parse(r[k], remap)
          copy[k] = JSON.stringify(parsed)
        } else copy[k] = remap(k, r[k])
      }
      if (t === 'works')
        Object.assign(copy, {
          title: r.title.slice(0, 491) + '（復元）',
          active: 0,
          deleted_at: null,
          archived_at: null,
          revision: r.revision + 1,
          updated_at: new Date().toISOString(),
        })
      return copy
    })
    for (let i = 0; i < rows.length; i += 50)
      writes.push(q(sql, JSON.stringify(rows.slice(i, i + 50))))
  }
  writes.push(
    q(
      "INSERT INTO changes(id,work_id,source,action,after_json) VALUES(?,?,?,'import_copy',?)",
      a.operation_id,
      workId,
      source,
      JSON.stringify(summary),
    ),
  )
  try {
    await db.batch(writes)
  } catch {
    const again = await replay()
    if (again) return again
    fail('復元できません。元の作品は変更されていません')
  }
  return { ...summary, id: workId }
}

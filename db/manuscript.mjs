import { schedule } from './schedule.mjs'
import { capture } from './capture.mjs'
import { activityDefinitions, kpi, journalWrite } from './activity.mjs'
import { planDefinitions, planQueries, planContext, planWrites } from './plan.mjs'
import { castDefinitions, castQueries, castView, castWrites } from './cast.mjs'
import { plotQueries, projectPlot, plotWrites } from './plot.mjs'
import { z } from 'zod/v4'
import { WorkError } from './works.mjs'
const key = z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/)
const base = { work_id: key }
const write = {
  ...base,
  revision: z.number().int().positive().describe('作品の最新版番号'),
  operation_id: key.describe('操作ごとのUUID。再送時は維持'),
}
const target = { ...write, id: key }
const title = z.string().trim().max(500).optional()
const text = z.string().max(30000).optional()
const chapter = { title, description: text }
const scene = {
  title,
  synopsis: text,
  memo: text,
  goal: z.number().int().positive().nullable().optional(),
  words: z.number().int().nonnegative().optional().describe('変更後の総文字数'),
  prepared: z.boolean().optional(),
  draft_done: z.boolean().optional(),
}
const number = z.number().int().min(1).max(15)
const castDefs = castDefinitions({ base, write, target, key })
const planDefs = planDefinitions({ base, write, key })
const activityDefs = activityDefinitions({ base, write, key })
const defs = {
  ...activityDefs,
  ...planDefs,
  ...castDefs,
  get_plot: [
    '掲載順のプロット。chapters=章と単独シーン、scenes=あらすじ、steps=展開IDと本文まで。ON/OFFはupdate_workのpatch.beats_enabledで変更',
    { ...base, level: z.enum(['chapters', 'scenes', 'steps']).optional() },
  ],
  set_scene_plot: [
    'シーンの展開・ビートを指定した配列で置換。省略した配列は維持。既存の展開はget_plotのIDを保持、新規はID不要。ビートは連続番号、空配列で解除',
    {
      ...target,
      steps: z
        .array(z.strictObject({ id: key.optional(), body: z.string().trim().min(1).max(10000) }))
        .optional(),
      beats: z.array(number).max(15).optional(),
    },
  ],
  set_beat_heading: [
    '固定ビートの作品別見出しを編集',
    { ...write, number, heading: z.string().trim().max(500) },
  ],
  get_manuscript: ['本棚の作品の章・シーン、進捗、活動記録、ゴミ箱を取得', base],
  add_chapter: ['作品末尾に章を追加', { ...write, ...chapter }],
  edit_chapter: ['章のタイトル・説明を変更', { ...target, patch: z.strictObject(chapter) }],
  add_scene: [
    'シーン追加。初期値は執筆実績に含めない',
    { ...write, ...scene, chapter_id: key.nullable().optional() },
  ],
  edit_scene: [
    '変更項目のみ指定。執筆・推敲・完了の実施日は必須。initialは初期登録のみ',
    {
      ...target,
      patch: z.strictObject(scene),
      date: z.iso.date().optional(),
      mode: z.enum(['writing', 'initial']).optional(),
    },
  ],
  reorder_item: [
    '章またはシーンを移動。章と単独シーンはchapter_id=null。移動後の所属内で1始まりの位置',
    { ...target, chapter_id: key.nullable(), position: z.number().int().positive() },
  ],
  trash_item: ['確認後ゴミ箱へ。章内シーンは作品直下に残す', target],
  restore_item: [
    '章またはシーンを復元。章復元時にシーンを自動で取り戻さない。シーンは章IDかnullで直下、位置は1始まり',
    {
      ...target,
      chapter_id: key.nullable().optional(),
      position: z.number().int().positive().optional(),
    },
  ],
}
export const manuscriptTools = Object.entries(defs).map(([name, [description, shape]]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(z.strictObject(shape)),
}))
const fail = (m) => {
  throw new WorkError(m)
}
const stale = '更新があります。作品を再読込してください'
const parent = (r) => r.chapter_id ?? null
const order = (a, b) => a.position - b.position || a.id.localeCompare(b.id)
export async function manuscriptCommand(db, source, name, input) {
  const parsed = z.strictObject(defs[name][1]).safeParse(input)
  if (!parsed.success) fail('入力を確認してください：' + parsed.error.issues[0].path.join('.'))
  const a = parsed.data,
    w = a.work_id
  const touched = new Set()
  const q = (sql, ...args) => {
    const table = /^(?:INSERT INTO|UPDATE) (\w+)/i.exec(sql)?.[1]
    if (table) touched.add(table)
    return db.prepare(sql).bind(...args)
  }
  if (name === 'get_kpi') return kpi(db, q, a)
  const journal = Object.hasOwn(activityDefs, name)
  // 成功後の再送は古い版番号を持つため、版の照合より先に同一操作の保存結果を探す。
  async function retry() {
    const row = await q('SELECT action,after_json FROM changes WHERE id=?', a.operation_id).first()
    if (!row) return null
    const saved = JSON.parse(row.after_json)
    if (row.action !== name || JSON.stringify(saved.request) !== JSON.stringify(a))
      fail('操作IDが使用済みです')
    return { ...saved.result, replayed: true }
  }
  const planning = Object.hasOwn(planDefs, name)
  const sync = name === 'edit_scene' || name === 'trash_item'
  const casting = Object.hasOwn(castDefs, name)
  const reading =
    name === 'get_plan' || name === 'get_cast' || name === 'get_manuscript' || name === 'get_plot'
  if (!reading) {
    const old = await retry()
    if (old) return old
  }
  const queries = [
    q(
      'SELECT id,title,revision,beats_enabled,draft_target_on,draft_completed_on,deadline FROM works WHERE id=? AND deleted_at IS NULL',
      w,
    ),
    ...['chapters', 'scenes'].map((t) => q('SELECT * FROM ' + t + ' WHERE work_id=?', w)),
  ]
  if (name === 'get_manuscript')
    queries.push(
      q(
        'SELECT scene_id,performed_on,kind,delta,body FROM activities WHERE work_id=? AND deleted_at IS NULL ORDER BY performed_on DESC,created_at DESC,rowid DESC',
        w,
      ),
    )
  if (['get_plot', 'set_scene_plot', 'set_beat_heading'].includes(name))
    queries.push(...plotQueries(q, w))
  if (casting || name === 'get_manuscript') queries.push(...castQueries(q, w))
  if (journal && a.activity_id)
    queries.push(
      q(
        'SELECT * FROM activities WHERE work_id=? AND id=? AND deleted_at IS NULL',
        w,
        a.activity_id,
      ),
    )
  if (planning || sync) queries.push(...planQueries(q, w))
  const [works, chapters, scenes, ...extra] = await db.batch(queries)
  const log = extra[0]
  const work = works.results[0]
  if (!work) fail('作品が見つかりません')
  work.beats_enabled = !!work.beats_enabled
  const rows = [
    ...chapters.results.map((r) => ({ ...r, type: 'chapter' })),
    ...scenes.results.map((r) => ({
      ...r,
      type: 'scene',
      prepared: !!r.prepared,
      draft_done: !!r.draft_done,
    })),
  ]
  const active = rows.filter((r) => !r.deleted_at)
  const group = (id) => active.filter((r) => parent(r) === id).sort(order)
  const items = group(null).flatMap((r) => (r.type === 'chapter' ? [r, ...group(r.id)] : [r]))
  const ctx =
    planning || sync ? planContext({ extra, work, items, now: new Date().toISOString() }) : null
  if (reading) {
    if (planning) return ctx.view
    if (name === 'get_cast') return { work, ...castView(items, extra, a) }
    if (name === 'get_plot') return projectPlot(work, items, a.level ?? 'scenes', extra)
    const list = items.filter((r) => r.type === 'scene'),
      events = log.results
    return {
      work,
      items,
      cast: castView(items, extra.slice(1)),
      trash: rows.filter((r) => r.deleted_at),
      events,
      total: list.length,
      prepared: list.filter((r) => r.prepared).length,
      done: list.filter((r) => r.draft_done).length,
      words: list.reduce((n, r) => n + r.words, 0),
      days: new Set(events.map((e) => e.performed_on)).size,
      net: events.reduce((n, e) => n + e.delta, 0),
      growth: events.reduce((n, e) => n + Math.max(0, e.delta), 0),
    }
  }
  if (work.revision !== a.revision) return (await retry()) ?? fail(stale)
  const now = new Date().toISOString(),
    id = a.id ?? (journal ? a.activity_id : null) ?? crypto.randomUUID()
  const item = rows.find((r) => r.id === id)
  if (!casting && a.id && (!item || !!item.deleted_at !== (name === 'restore_item')))
    fail('対象が見つかりません')
  const isScene = item ? item.type === 'scene' : name === 'add_scene'
  const table = isScene ? 'scenes' : 'chapters'
  const validParent = (p) => active.some((r) => r.type === 'chapter' && r.id === p)
  if (a.chapter_id && (!isScene || !validParent(a.chapter_id))) fail('移動先の章がありません')
  const writes = [],
    events = []
  function update(r, values) {
    const cols = Object.keys(values)
    if (!cols.length) fail('変更項目を指定してください')
    writes.push(
      q(
        'UPDATE ' +
          (r.type === 'scene' ? 'scenes' : 'chapters') +
          ' SET ' +
          cols.map((k) => k + '=?').join(',') +
          ',updated_at=?,revision=revision+1 WHERE work_id=? AND id=?',
        ...Object.values(values).map((v) => (typeof v === 'boolean' ? Number(v) : v)),
        now,
        w,
        r.id,
      ),
    )
  }
  function arrange(list, p) {
    list.forEach((r, i) => {
      if (r.position !== i + 1 || parent(r) !== p)
        update(r, { position: i + 1, ...(r.type === 'scene' ? { chapter_id: p } : {}) })
    })
  }
  let before = item ?? null
  let planResult
  if (journal) {
    before = journalWrite({ a, active, name, now, q, writes, extra, id })
  } else if (planning) {
    before = ctx.view.weeks.map((g) => ({ id: g.id, ids: g.rows.map((s) => s.id) }))
    let adjustment
    if (name === 'adjust_schedule') {
      let result
      try {
        result = schedule(ctx.view, a.operations)
      } catch (e) {
        fail(e.message)
      }
      const { diff, warnings } = result
      // 保存時にも再計算する。日付や警告が変わった案には、以前の確認結果を使えない。
      const content = JSON.stringify([w, a.revision, ctx.view.today, a.operations, diff, warnings])
      const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
      const token = Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join(
        '',
      )
      if (a.preview) return { work_id: w, revision: a.revision, diff, warnings, token }
      if (!diff.length) fail('変更がありません')
      if (a.confirm !== token) fail('変更案を再確認してください')
      adjustment = { diff, warnings }
    }
    planResult = planWrites({ ctx, name, a, q, now, writes, events, item, adjustment })
    if (a.preview) return planResult
  } else if (casting) {
    before = castWrites({ q, a, id, now, name, writes, active, extra })
  } else if (name === 'set_scene_plot' || name === 'set_beat_heading') {
    before = plotWrites({ q, a, now, work, item, name, writes, plot: extra })
    if (item) update(item, { title: item.title })
  } else if (!item) {
    const p = a.chapter_id ?? null
    const values = {
      id,
      work_id: w,
      position: group(p).length + 1,
      created_at: now,
      updated_at: now,
      ...(isScene ? { chapter_id: p } : {}),
    }
    for (const k of Object.keys(isScene ? scene : chapter))
      if (a[k] !== undefined) values[k] = typeof a[k] === 'boolean' ? Number(a[k]) : a[k]
    const keys = Object.keys(values)
    writes.push(
      q(
        'INSERT INTO ' +
          table +
          ' (' +
          keys.join(',') +
          ') VALUES (' +
          keys.map(() => '?').join(',') +
          ')',
        ...Object.values(values),
      ),
    )
  } else if (a.patch) {
    if (isScene !== (name === 'edit_scene')) fail('対象の種類が違います')
    const patch = a.patch
    if (isScene && a.mode !== 'initial') {
      const delta = (patch.words ?? item.words) - item.words
      if (delta) events.push(['writing', delta])
      if (patch.prepared && !item.prepared) events.push(['prepared', 0])
      if (patch.draft_done && !item.draft_done) events.push(['draft_done', 0])
      if (events.length && !a.date) fail('実施日を指定してください')
    }
    update(item, patch)
  } else if (name === 'trash_item') {
    const list = group(parent(item))
    list.splice(list.indexOf(item), 1, ...(isScene ? [] : group(id)))
    arrange(list, parent(item))
    update(item, { deleted_at: now })
  } else if (name === 'restore_item') {
    const p =
      a.chapter_id !== undefined ? a.chapter_id : validParent(parent(item)) ? parent(item) : null
    const list = group(p)
    if (a.position > list.length + 1) fail('復元位置を確認してください')
    list.splice(Math.max(0, (a.position ?? item.position) - 1), 0, item)
    update(item, { deleted_at: null })
    arrange(list, p)
  } else {
    const p = a.chapter_id,
      list = group(p).filter((r) => r !== item)
    if (a.position > list.length + 1) fail('移動位置を確認してください')
    if (parent(item) !== p)
      arrange(
        group(parent(item)).filter((r) => r !== item),
        parent(item),
      )
    list.splice(a.position - 1, 0, item)
    arrange(list, p)
  }
  if (sync) planWrites({ ctx, name, a, q, now, writes, events, item })
  const result = {
    ...planResult,
    ...(planning ? {} : name === 'set_beat_heading' ? { number: a.number } : { id }),
    work_id: w,
    revision: a.revision + 1,
    events,
  }
  // 競合時は副問い合わせがNULLを返し、work_idのNOT NULL制約でバッチ全体を取り消す。
  const guard = q(
    'INSERT INTO changes(id,work_id,source,action,before_json,after_json) VALUES(?,(SELECT id FROM works WHERE id=? AND revision=? AND deleted_at IS NULL),?,?,?,?)',
    a.operation_id,
    w,
    a.revision,
    source,
    name,
    JSON.stringify({ delta: {} }),
    JSON.stringify({ request: a, result }),
  )
  for (const [kind, delta] of events)
    writes.push(
      q(
        'INSERT INTO activities(id,work_id,operation_id,scene_id,performed_on,kind,delta,body,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        crypto.randomUUID(),
        w,
        a.operation_id,
        id,
        a.date,
        kind,
        delta,
        a.patch.title ?? item.title,
        now,
      ),
    )
  const audit = capture(q, touched, w, a.operation_id)
  try {
    await db.batch([
      guard,
      ...audit.before,
      ...writes,
      ...audit.after,
      q('UPDATE works SET revision=revision+1,updated_at=? WHERE id=?', now, w),
    ])
  } catch (e) {
    const again = await retry()
    if (again) return again
    if ((await q('SELECT revision FROM works WHERE id=?', w).first())?.revision !== a.revision)
      fail(stale)
    throw e
  }
  return result
}

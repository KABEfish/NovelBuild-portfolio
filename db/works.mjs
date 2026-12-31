import { z } from 'zod/v4'

const key = z.string().regex(/^[a-zA-Z0-9_-]{8,100}$/)
const op = { operation_id: key.describe('操作ごとに新しいUUID。再送時だけ同じ値を使用') }
const target = { ...op, id: key, revision: z.number().int().positive() }
const title = z.string().trim().min(1).max(500)
const day = z.iso.date().nullable()
const optionalText = z.string().trim().max(2000).nullable().optional()
const settings = z.strictObject({
  series: optionalText,
  genre: optionalText,
  folder: optionalText,
  notion: z
    .string()
    .url()
    .regex(/^https?:\/\//i)
    .nullable()
    .optional(),
  tags: z.array(z.string().trim().min(1).max(100)).optional(),
  story_start: day.optional(),
  revision_enabled: z.boolean().optional(),
  tabs: z
    .array(z.enum(['manuscript', 'plot', 'people', 'plan', 'activity', 'history', 'settings']))
    .length(7)
    .refine((v) => new Set(v).size === 7)
    .optional(),
})
const fields = {
  settings: settings.optional(),
  title,
  stage: z
    .enum(['構想中', 'プロット作成中', '初稿執筆中', '推敲中', '最終確認中', '完成', '保留'])
    .nullable(),
  active: z.boolean(),
  beats_enabled: z.boolean(),
  goal: z.number().int().positive().nullable(),
  deadline: day,
  draft_target_on: day,
  completed_on: day,
  deadline_title: z.string().max(500).nullable(),
  logline: z.string().max(5000).nullable(),
  memo: z.string().max(50000).nullable(),
}
const patch = z.strictObject(fields).partial()
const defs = {
  list_works: [
    '本棚・アーカイブ・ゴミ箱の作品一覧',
    z.strictObject({ view: z.enum(['shelf', 'archive', 'trash']).optional() }),
  ],
  get_home: [
    '作品ホームの基本情報と直近の変更、文字数・章別の準備・初稿進捗',
    z.strictObject({ id: key }),
  ],
  get_work: ['作品IDで詳細と最新版番号を確認', z.strictObject({ id: key })],
  create_work: ['作品を登録。必須の作品情報はタイトルのみ', patch.extend({ ...op, title })],
  update_work: [
    '最新の版番号を指定し変更項目だけを更新。完成日は初回のみ',
    z.strictObject({ ...target, patch }),
  ],
  archive_work: ['本棚からアーカイブに移す', z.strictObject(target)],
  unarchive_work: ['アーカイブから本棚へ戻す', z.strictObject(target)],
  trash_work: ['本人の確認後に作品をゴミ箱へ移す。永久削除しない', z.strictObject(target)],
  restore_work: ['ゴミ箱から元の棚に復元', z.strictObject(target)],
}
export const workTools = Object.entries(defs).map(([name, [description, schema]]) => ({
  name,
  description,
  inputSchema: z.toJSONSchema(schema),
}))
export class WorkError extends Error {}
function fail(message) {
  throw new WorkError(message)
}
const conflict = '更新があります。作品を再取得して変更内容を確認してください'
const expose = (row) => ({
  ...row,
  active: !!row.active,
  beats_enabled: !!row.beats_enabled,
  settings: JSON.parse(row.settings),
})

export async function workCommand(db, source, name, input) {
  if (!Object.hasOwn(defs, name)) fail('未対応の操作です')
  const parsed = defs[name][1].safeParse(input)
  if (!parsed.success)
    fail('入力を確認してください（' + (parsed.error.issues[0].path.join('.') || '項目名') + '）')
  const a = parsed.data
  const stmt = (sql, ...args) => db.prepare(sql).bind(...args)
  if (name === 'list_works') {
    const where = {
      shelf: 'deleted_at IS NULL AND archived_at IS NULL',
      archive: 'deleted_at IS NULL AND archived_at IS NOT NULL',
      trash: 'deleted_at IS NOT NULL',
    }[a.view ?? 'shelf']
    const { results } = await db
      .prepare(
        'SELECT id,title,revision,stage,active,updated_at,archived_at,deleted_at,goal,deadline,draft_target_on,settings,(SELECT coalesce(sum(words),0) FROM scenes WHERE work_id=works.id AND deleted_at IS NULL) words FROM works WHERE ' +
          where +
          ' ORDER BY updated_at DESC,id',
      )
      .all()
    return results.map((r) => ({ ...r, active: !!r.active, settings: JSON.parse(r.settings) }))
  }
  const read = async (id) => {
    const row = await stmt('SELECT * FROM works WHERE id=?', id).first()
    if (!row) fail('作品が見つかりません')
    return expose(row)
  }
  if (name === 'get_work') return read(a.id)
  if (name === 'get_home') {
    const [books, chapters, recent] = await db.batch([
      stmt('SELECT * FROM works WHERE id=? AND deleted_at IS NULL', a.id),
      stmt(
        'SELECT chapter_id,count(*) total,sum(words) words,sum(prepared) prepared,sum(draft_done) done FROM scenes WHERE work_id=? AND deleted_at IS NULL GROUP BY chapter_id',
        a.id,
      ),
      stmt(
        'SELECT action,source,created_at FROM changes WHERE work_id=? ORDER BY rowid DESC LIMIT 5',
        a.id,
      ),
    ])
    if (!books.results.length) fail('作品が見つかりません')
    const rows = chapters.results
    const sum = (k) => rows.reduce((n, r) => n + r[k], 0)
    const complete = (k) => rows.filter((r) => r.chapter_id && r[k] === r.total).length
    return {
      work: expose(books.results[0]),
      total: sum('total'),
      words: sum('words'),
      prepared: sum('prepared'),
      done: sum('done'),
      prepared_chapters: complete('prepared'),
      done_chapters: complete('done'),
      recent: recent.results,
    }
  }

  // Zod normalizes key order. A retry must describe exactly the same command.
  const retry = async () => {
    const old = await stmt(
      'SELECT action,after_json FROM changes WHERE id=?',
      a.operation_id,
    ).first()
    if (!old) return null
    const saved = JSON.parse(old.after_json)
    if (old.action !== name || JSON.stringify(saved?.request) !== JSON.stringify(a))
      fail('操作IDが別の変更に使用されています')
    return { ...saved.work, replayed: true }
  }
  const existing = await retry()
  if (existing) return existing
  const creating = name === 'create_work'
  const id = creating ? crypto.randomUUID() : a.id
  const before = creating ? null : await read(id)
  if (before && before.revision !== a.revision) return (await retry()) ?? fail(conflict)
  const now = new Date().toISOString()
  const work = before
    ? { ...before, revision: a.revision + 1, updated_at: now }
    : {
        id,
        revision: 1,
        created_at: now,
        updated_at: now,
        deleted_at: null,
        archived_at: null,
        stage: null,
        active: false,
        beats_enabled: false,
        goal: null,
        deadline: null,
        deadline_title: null,
        draft_target_on: null,
        draft_completed_on: null,
        completed_on: null,
        memo: null,
        logline: null,
        settings: {},
      }
  if (!!work.deleted_at !== (name === 'restore_work')) fail('ゴミ箱の状態を確認してください')
  if (creating || name === 'update_work') {
    const { operation_id, ...values } = a
    const data = creating ? values : a.patch
    if (!Object.keys(data).length) fail('変更項目を指定してください')
    Object.assign(work, data)
    if (data.settings) {
      work.settings = { ...before?.settings, ...data.settings }
      if (data.settings.tags) work.settings.tags = [...new Set(data.settings.tags)]
    }
    if (before && data.draft_target_on) {
      const draft = await stmt(
        "SELECT start_on FROM plan_phases WHERE work_id=? AND kind='draft' AND deleted_at IS NULL",
        id,
      ).first()
      if (draft?.start_on > data.draft_target_on)
        fail('初稿目標日は初稿工程の開始日以降にしてください')
    }
    if (
      work.completed_on !== (before?.completed_on ?? null) &&
      (before?.completed_on || work.stage !== '完成')
    )
      fail('初回の作品完成日は完成時に登録し、再開時も保持します')
    if (work.stage === '完成' && before?.stage !== '完成') work.active = false
    if (work.active && work.archived_at) fail('アーカイブ中は執筆中にできません')
  } else if (name === 'trash_work') work.deleted_at = now
  else if (name === 'restore_work') work.deleted_at = null
  else {
    const archive = name === 'archive_work'
    if (archive === !!work.archived_at) fail('既に指定された状態です')
    work.archived_at = archive ? now : null
    work.active = false
  }
  // Columns come only from the fixed field list. Ignore unrelated future columns.
  const cols = [...Object.keys(fields), 'revision', 'updated_at', 'archived_at', 'deleted_at']
  const vals = cols.map((k) =>
    k === 'settings'
      ? JSON.stringify(work[k])
      : typeof work[k] === 'boolean'
        ? Number(work[k])
        : work[k],
  )
  const mutation = creating
    ? stmt(
        'INSERT INTO works(id,created_at,' +
          cols.join(',') +
          ') VALUES(?,?,' +
          cols.map(() => '?').join(',') +
          ')',
        id,
        now,
        ...vals,
      )
    : stmt(
        'UPDATE works SET ' + cols.map((k) => k + '=?').join(',') + ' WHERE id=? AND revision=?',
        ...vals,
        id,
        a.revision,
      )
  const audit = stmt(
    'INSERT INTO changes(id,work_id,source,action,before_json,after_json) SELECT ?,?,?,?,?,? FROM works WHERE id=? AND revision=?',
    a.operation_id,
    id,
    source,
    name,
    JSON.stringify(before),
    JSON.stringify({ request: a, work }),
    id,
    creating ? 1 : a.revision,
  )
  // For updates the history insert checks the old revision before the CAS in the same D1 transaction.
  let batch
  try {
    batch = await db.batch(creating ? [mutation, audit] : [audit, mutation])
  } catch (e) {
    const again = await retry()
    if (again) return again
    throw e
  }
  if (!batch[0].meta.changes) return (await retry()) ?? fail(conflict)
  return work
}

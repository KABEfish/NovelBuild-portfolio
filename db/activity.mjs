import { z } from 'zod/v4'
import { WorkError } from './works.mjs'
const today = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)
const add = (d, n) => new Date(Date.parse(d) + 86400000 * n).toISOString().slice(0, 10)
const period = z.iso.date().refine((d) => d >= '0002-01-01' && d < '9999-12-01')
export function activityDefinitions({ base, key, write }) {
  const fields = {
    body: z.string().trim().min(1).max(5000),
    date: period.optional(),
    category: z.enum(['執筆', '推敲', '設定', '構成', '資料調査', 'その他']).optional(),
    scene_id: key.nullable().optional(),
  }
  return {
    get_kpi: [
      '活動カレンダーと制作日誌はdateの月。日・週・月は指定日まで。前週・前月は同じ経過日数。work_id省略時は全作品（ゴミ箱を除く）、active_onlyで執筆中に限定',
      {
        work_id: base.work_id.optional(),
        date: period.optional(),
        active_only: z.boolean().optional(),
        summary_only: z.boolean().optional(),
      },
    ],
    add_journal: [
      '活動内容を手動記録。文章中の数字は執筆文字数に加算しない',
      { ...write, ...fields },
    ],
    edit_journal: [
      '手動記録の内容や日付を訂正。自動記録の日付はcorrect_activity_dateを使用',
      { ...write, activity_id: key, patch: z.strictObject(fields).partial() },
    ],
    remove_journal: ['確認後、手動記録を日誌と実績から除外する', { ...write, activity_id: key }],
  }
}
function summary(rows) {
  return {
    net: rows.reduce((sum, e) => sum + e.delta, 0),
    growth: rows.reduce((sum, e) => sum + Math.max(e.delta, 0), 0),
    days: new Set(rows.map((e) => e.performed_on)).size,
    count: rows.length,
    drafts: rows.filter((e) => e.kind === 'draft_done').length,
  }
}
export async function kpi(db, q, a) {
  const d = a.date ?? today(),
    month = d.slice(0, 8) + '01',
    prevEnd = add(month, -1),
    prev = prevEnd.slice(0, 8) + '01'
  const end = add(add(month, 32).slice(0, 8) + '01', -1)
  const week = add(d, -((new Date(d).getUTCDay() + 6) % 7))
  const cap = Math.min(Number(d.slice(-2)), Number(prevEnd.slice(-2))) - 1
  const where =
    'w.deleted_at IS NULL' +
    (a.active_only ? ' AND w.active=1 AND w.archived_at IS NULL' : '') +
    (a.work_id ? ' AND w.id=?' : '')
  const args = a.work_id ? [a.work_id] : []
  const [books, records] = await db.batch([
    q(
      'SELECT w.id,w.revision,w.title,w.active,w.archived_at FROM works w WHERE ' +
        where +
        ' ORDER BY w.title,w.id',
      ...args,
    ),
    q(
      'SELECT a.id,a.work_id,a.performed_on,a.created_at,a.scene_id,a.kind,a.delta,a.body,c.source FROM activities a JOIN works w ON w.id=a.work_id JOIN changes c ON a.operation_id=c.id WHERE ' +
        where +
        ' AND a.deleted_at IS NULL AND a.performed_on BETWEEN ? AND ? ORDER BY a.performed_on DESC,a.rowid DESC',
      ...args,
      prev,
      end,
    ),
  ])
  if (a.work_id && !books.results.length) throw new WorkError('対象作品が見つかりません')
  const range = (rows, from, to) =>
    rows.filter((e) => e.performed_on >= from && e.performed_on <= to)
  function stats(rows) {
    const calc = (from, to) => ({ from, to, ...summary(range(rows, from, to)) })
    function compare(from, to, oldStart, oldEnd) {
      const current = calc(from, to),
        previous = calc(oldStart, oldEnd)
      const change = Object.fromEntries(
        ['net', 'growth', 'days', 'drafts', 'count'].map((k) => [k, current[k] - previous[k]]),
      )
      return { current, previous, change }
    }
    return {
      day: calc(d, d),
      week: calc(week, d),
      month: calc(month, d),
      weekly: compare(week, d, add(week, -7), add(d, -7)),
      monthly: compare(month, add(month, cap), prev, add(prev, cap)),
    }
  }
  const rows = records.results
  if (a.summary_only)
    return {
      date: d,
      ...stats(rows),
      activity_dates: [...new Set(range(rows, week, d).map((e) => e.performed_on))],
    }
  const journal = range(rows, month, end)
  const dates = [...new Set(journal.map((e) => e.performed_on))]
  return {
    date: d,
    today: today(),
    ...stats(rows),
    journal,
    calendar: dates.map((date) => ({ date, ...summary(range(journal, date, date)) })),
    works: books.results.map((w) => ({ ...w, ...stats(rows.filter((e) => e.work_id === w.id)) })),
  }
}
export function journalWrite({ a, active, name, now, q, writes, extra, id }) {
  const old = extra[0]?.results[0]
  if (name !== 'add_journal' && !old?.kind.startsWith('manual:'))
    throw new WorkError('対象の手動記録がありません')
  const f = a.patch ?? a
  if (f.scene_id && !active.some((s) => s.type === 'scene' && s.id === f.scene_id))
    throw new WorkError('同じ作品のシーンを指定してください')
  if (name === 'add_journal') {
    writes.push(
      q(
        'INSERT INTO activities(id,work_id,operation_id,scene_id,performed_on,kind,body,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
        id,
        a.work_id,
        a.operation_id,
        a.scene_id ?? null,
        a.date ?? today(),
        'manual:' + (a.category ?? 'その他'),
        a.body,
        now,
        now,
      ),
    )
  } else if (name === 'remove_journal') {
    writes.push(
      q(
        'UPDATE activities SET deleted_at=?,updated_at=?,revision=revision+1 WHERE id=?',
        now,
        now,
        old.id,
      ),
    )
  } else {
    if (!Object.keys(f).length) throw new WorkError('変更内容を指定してください')
    writes.push(
      q(
        'UPDATE activities SET performed_on=?,kind=?,body=?,scene_id=?,updated_at=?,revision=revision+1 WHERE id=?',
        f.date ?? old.performed_on,
        f.category ? 'manual:' + f.category : old.kind,
        f.body ?? old.body,
        f.scene_id === undefined ? old.scene_id : f.scene_id,
        now,
        old.id,
      ),
    )
  }
  return old ?? null
}

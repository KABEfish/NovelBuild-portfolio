import { WorkError } from './works.mjs'
const names = [
  'オープニング・イメージ',
  'テーマの提示',
  'セットアップ',
  'きっかけ',
  '悩みのとき',
  '第二幕への突入',
  'Bストーリー',
  'お楽しみ',
  'ミッドポイント',
  '迫り来る悪い奴ら',
  'すべてを失って',
  '心の暗闇',
  '第三幕への突入',
  'フィナーレ',
  'ファイナル・イメージ',
]
const act = (n) => (n <= 5 ? 1 : n <= 12 ? 2 : 3)
const fail = (m) => {
  throw new WorkError(m)
}

export function plotQueries(q, w) {
  return [
    q(
      'SELECT id,scene_id,body FROM scene_steps WHERE work_id=? AND deleted_at IS NULL ORDER BY position',
      w,
    ),
    q('SELECT number,heading FROM beats WHERE work_id=? AND deleted_at IS NULL ORDER BY number', w),
    q(
      'SELECT l.scene_id,b.number FROM scene_beats l JOIN beats b ON l.beat_id=b.id WHERE l.work_id=? AND b.deleted_at IS NULL AND l.deleted_at IS NULL ORDER BY b.number',
      w,
    ),
  ]
}
export function projectPlot(work, items, level, [steps, beats, links]) {
  const enabled = !!work.beats_enabled
  const chapters = new Map()
  const rows = []
  for (const item of items) {
    const { id, type, title, chapter_id, description, synopsis } = item
    const row = { id, type, title }
    if (type === 'chapter') {
      row.description = description
      if (enabled) row.acts = []
      chapters.set(id, row)
    } else {
      row.chapter_id = chapter_id
      if (enabled) {
        row.beats = links.results.filter((l) => l.scene_id === id).map((l) => l.number)
        const chapter = chapters.get(chapter_id)
        if (chapter) chapter.acts = [...new Set([...chapter.acts, ...row.beats.map(act)])].sort()
      }
      if (level === 'chapters' && chapter_id) continue
      if (level !== 'chapters') row.synopsis = synopsis
      if (level === 'steps')
        row.steps = steps.results
          .filter((s) => s.scene_id === id)
          .map(({ id, body }) => ({ id, body }))
    }
    rows.push(row)
  }
  const catalog = enabled
    ? names.map((name, i) => ({
        name,
        number: i + 1,
        act: act(i + 1),
        heading: beats.results.find((b) => b.number === i + 1)?.heading ?? '',
      }))
    : undefined
  return { work, level, items: rows, catalog }
}
export function plotWrites({ q, a, now, work, item, name, writes, plot }) {
  const w = a.work_id
  if (!work.beats_enabled && (a.beats || name === 'set_beat_heading'))
    fail('ビート管理をONにしてください')
  function beat(number, heading) {
    writes.push(
      q(
        'INSERT INTO beats(id,work_id,number,heading) VALUES(?,?,?,?) ON CONFLICT(work_id,number) DO ' +
          (heading === undefined
            ? 'NOTHING'
            : 'UPDATE SET heading=excluded.heading,revision=revision+1,updated_at=CURRENT_TIMESTAMP'),
        crypto.randomUUID(),
        w,
        number,
        heading ?? null,
      ),
    )
  }
  if (name === 'set_beat_heading') {
    beat(a.number, a.heading)
    return plot[1].results.find((b) => b.number === a.number) ?? null
  }
  if (item.type !== 'scene' || (!a.steps && !a.beats))
    fail('シーンの展開またはビートを指定してください')
  const previous = plot[0].results.filter((s) => s.scene_id === a.id)
  if (a.steps) {
    const ids = new Set()
    for (const step of a.steps) {
      if (step.id && (!previous.some((s) => s.id === step.id) || ids.has(step.id)))
        fail('展開IDが無効または重複しています')
      if (step.id) ids.add(step.id)
    }
    for (const step of previous)
      if (!ids.has(step.id))
        writes.push(
          q(
            'UPDATE scene_steps SET deleted_at=?,updated_at=?,revision=revision+1 WHERE id=?',
            now,
            now,
            step.id,
          ),
        )
    a.steps.forEach(({ id, body }, i) => {
      if (id)
        writes.push(
          q(
            'UPDATE scene_steps SET position=?,body=?,updated_at=?,revision=revision+1 WHERE id=?',
            i + 1,
            body,
            now,
            id,
          ),
        )
      else
        writes.push(
          q(
            'INSERT INTO scene_steps(id,work_id,scene_id,position,body) VALUES(?,?,?,?,?)',
            crypto.randomUUID(),
            w,
            a.id,
            i + 1,
            body,
          ),
        )
    })
  }
  if (a.beats) {
    const numbers = [...a.beats].sort((x, y) => x - y)
    if (numbers.some((n, i) => i && n !== numbers[i - 1] + 1))
      fail('連続する番号を重複なく選んでください')
    writes.push(
      q(
        'UPDATE scene_beats SET deleted_at=?,updated_at=?,revision=revision+1 WHERE scene_id=? AND deleted_at IS NULL',
        now,
        now,
        a.id,
      ),
    )
    for (const number of numbers) {
      beat(number)
      writes.push(
        q(
          'INSERT INTO scene_beats(id,work_id,scene_id,beat_id) SELECT ?,?,?,id FROM beats WHERE work_id=? AND number=? ON CONFLICT(scene_id,beat_id) DO UPDATE SET deleted_at=NULL,updated_at=?,revision=revision+1',
          crypto.randomUUID(),
          w,
          a.id,
          w,
          number,
          now,
        ),
      )
    }
  }
  return {
    steps: previous,
    beats: plot[2].results.filter((l) => l.scene_id === a.id).map((l) => l.number),
  }
}

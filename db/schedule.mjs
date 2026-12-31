// ガントのプレビューと保存処理で共有する日程計算。DBへの書き込みは行わない。
const fail = (message) => {
  throw Error(message)
}
const days = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000
const add = (d, n) => {
  const v = new Date(Date.parse(d) + 86400000 * n)
  if (!Number.isFinite(+v) || v.getUTCFullYear() < 1 || v.getUTCFullYear() > 9999)
    fail('日付が範囲外です')
  return v.toISOString().slice(0, 10)
}
const find = (list, id) => list.find((x) => x.id === id) ?? fail('この作品内に対象がありません')
const length = (p) => days(p.start_on, p.end_on) + 1
const check = (p) => {
  if (!p.start_on || !p.end_on || p.start_on > p.end_on)
    fail(
      p.title || p.name
        ? (p.title || p.name) + 'の開始日と終了日を確認してください'
        : '期間が不正です',
    )
}
export const movable = (g) =>
  !g.final && !g.rows.some((r) => r.closed || r.carried || r.done || r.words || r.started)
function allocate(list, total) {
  if (total < list.length)
    fail('各工程に最低1日必要です。締切まであと' + (list.length - total) + '日不足しています')
  const sum = list.reduce((s, p) => s + length(p), 0)
  const exact = list.map((p) => (total * length(p)) / sum)
  const sizes = exact.map((v) => Math.max(1, Math.floor(v)))
  let left = total - sizes.reduce((a, b) => a + b, 0)
  // 最低1日の制約で合計が超過することもある。理論値との差が大きい工程から1日ずつ補正する。
  while (left) {
    const sign = Math.sign(left)
    let best = -1
    for (let j = 0; j < sizes.length; j++) {
      if (sign < 0 && sizes[j] === 1) continue
      if (best < 0 || sign * (exact[j] - sizes[j]) > sign * (exact[best] - sizes[best])) best = j
    }
    sizes[best] += sign
    left -= sign
  }
  return sizes
}
export function schedule(plan, operations) {
  // 複数の操作は指定順に複製へ適用し、最後に元の計画との差分を求める。
  const view = structuredClone(plan)
  const { work, phases, weeks, tasks, today } = view
  const draft = phases.find((p) => p.kind === 'draft')
  const warnings = [],
    diff = []
  const groupOf = (v, id) => v.weeks.find((g) => g.rows.some((r) => !r.closed && r.id === id))
  for (const op of operations) {
    if (op.type === 'deadline') {
      work.deadline = op.date
      continue
    }
    if (op.type === 'task') {
      const t = find(tasks, op.id)
      if (t.done_on) fail('完了済みのタスクです')
      t.due_on = op.date
      continue
    }
    if (op.type === 'scene') {
      const from = groupOf(view, op.id),
        to = find(weeks, op.group_id)
      const scene = find(view.scenes, op.id)
      if (from === to) continue
      if (
        !from ||
        from.final ||
        to.final ||
        scene.done ||
        scene.words ||
        scene.started ||
        from.rows.some((r) => r.id === op.id && r.carried)
      )
        fail('確定済み・着手済み・持ち越しのシーンは移動できません')
      const i = from.rows.findIndex((r) => r.id === op.id && !r.closed)
      to.rows.push(...from.rows.splice(i, 1))
      continue
    }
    if (op.type === 'week') {
      const g = find(weeks, op.id)
      if (!movable(g)) fail('確定・着手済みの週は変更できません')
      check(op)
      g.start_on = op.start_on
      g.end_on = op.end_on
      continue
    }
    const p = find(phases, op.id)
    if (p.completed_at) fail('完了済みの工程です')
    if (p === draft && work.draft_completed_on) fail('初稿は完成済みです')
    const start = op.start_on ?? p.start_on,
      end = op.end_on ?? p.end_on
    if (!op.start_on && !op.end_on) fail('変更する日付を指定してください')
    check({ start_on: start, end_on: end })
    const method = op.follow ?? 'keep'
    const rest = method === 'keep' ? [] : phases.slice(phases.indexOf(p) + 1)
    if (method !== 'keep' && !rest.length) fail('後続工程がありません')
    for (const r of rest) {
      check(r)
      if (
        r.start_on <= today ||
        r.completed_at ||
        tasks.some((t) => t.phase_id === r.id && t.done_on) ||
        (r === draft &&
          (view.scenes.some((x) => x.words || x.done || x.started) ||
            work.draft_completed_on ||
            weeks.some((g) => !movable(g))))
      )
        fail(r.title + 'は着手済みです。手動で調整してください')
    }
    if (method === 'fit' && !work.deadline) fail('作品締切を設定してください')
    if (method === 'shift' && !p.end_on) fail('変更前の終了日が必要です')
    const delta = p.end_on ? days(p.end_on, end) : 0
    const sizes = method === 'fit' ? allocate(rest, days(end, work.deadline)) : []
    function set(r, a, b) {
      const shift = r.start_on ? days(r.start_on, a) : 0
      if (r === draft) {
        work.draft_target_on = b
        if (op.move_weeks !== false && shift && r.end_on && days(r.end_on, b) === shift) {
          for (const g of weeks)
            if (g.start_on > today && movable(g)) {
              g.start_on = add(g.start_on, shift)
              g.end_on = add(g.end_on, shift)
            }
        }
      }
      if (op.move_tasks && shift)
        for (const t of tasks)
          if (t.phase_id === r.id && !t.done_on && t.due_on) t.due_on = add(t.due_on, shift)
      r.start_on = a
      r.end_on = b
    }
    if (method === 'shift' && rest.some((r) => add(r.start_on, delta) <= today))
      fail('後続工程が今日以前に移動します。手動で調整してください')
    set(p, start, end)
    let cursor = end
    rest.forEach((r, i) => {
      if (method === 'shift') set(r, add(r.start_on, delta), add(r.end_on, delta))
      else {
        set(r, add(cursor, 1), add(cursor, sizes[i]))
        cursor = r.end_on
      }
    })
  }
  function record(type, id, name, before, after) {
    if (JSON.stringify(before) !== JSON.stringify(after))
      diff.push({ type, id, name, before, after })
  }
  const period = (r) => [r.start_on, r.end_on]
  record('deadline', work.id, '作品締切', plan.work.deadline, work.deadline)
  for (const p of phases) {
    record('phase', p.id, p.title, period(find(plan.phases, p.id)), period(p))
    if (work.deadline && p.end_on > work.deadline) warnings.push(p.title + 'が作品締切を超えます')
  }
  function outside(a, b, p) {
    return p && ((p.start_on && a < p.start_on) || (p.end_on && b > p.end_on))
  }
  for (const g of weeks) {
    record('week', g.id, g.name, period(find(plan.weeks, g.id)), period(g))
    if (outside(g.start_on, g.end_on, draft)) warnings.push(g.name + 'が初稿期間外です')
    if (!g.final && g.end_on < today) warnings.push(g.name + 'は終了済みの期間になります')
  }
  for (const t of tasks) {
    record('task', t.id, t.title, find(plan.tasks, t.id).due_on, t.due_on)
    if (t.due_on && outside(t.due_on, t.due_on, find(phases, t.phase_id)))
      warnings.push(t.title + 'が工程外です')
  }
  for (const id of new Set(operations.filter((o) => o.type === 'scene').map((o) => o.id))) {
    record('scene', id, find(view.scenes, id).title, groupOf(plan, id).id, groupOf(view, id).id)
  }
  return { view, diff, warnings }
}

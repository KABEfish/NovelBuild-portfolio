import { z } from 'zod/v4'
import { WorkError } from './works.mjs'
const fail = (m) => {
  throw new WorkError(m)
}
const uid = () => crypto.randomUUID()
const date = z.iso.date(),
  title = z.string().trim().min(1).max(300)
export function planDefinitions({ key, base, write }) {
  const period = { start_on: date, end_on: date }
  return {
    adjust_schedule: [
      'ガント一括調整。get_planでID・revisionを確認。operationsを順に適用。phaseのfollowはkeep=後続維持、shift=終了日差で移動、fit=締切固定で日数比再配分。全体移動時move_weeks既定true、move_tasks既定false。preview:trueで差分・警告を提示し、本人承認後のみ同一引数でpreview:falseとconfirmにtokenを指定',
      {
        ...write,
        preview: z.boolean(),
        confirm: z.string().optional(),
        operations: z
          .array(
            z.union([
              z.strictObject({
                type: z.literal('phase'),
                id: key,
                start_on: date.optional(),
                end_on: date.optional(),
                follow: z.enum(['keep', 'shift', 'fit']).optional(),
                move_weeks: z.boolean().optional(),
                move_tasks: z.boolean().optional(),
              }),
              z.strictObject({ type: z.literal('week'), id: key, ...period }),
              z.strictObject({ type: z.literal('task'), id: key, date }),
              z.strictObject({ type: z.literal('deadline'), date }),
              z.strictObject({ type: z.literal('scene'), id: key, group_id: key }),
            ]),
          )
          .min(1)
          .max(100),
      },
    ],
    get_plan: ['制作工程、当初計画、週間配分と実施日別の執筆実績を取得', base],
    init_plan: ['準備、初稿、推敲、最終確認の工程を作る', write],
    generate_weeks: [
      '初稿期間を7日ごとに均等配分。既存週は上書き不可。scene_idsで全シーンの執筆順を指定可能',
      { ...write, ...period, scene_ids: z.array(key).optional() },
    ],
    save_phase: [
      '工程を編集。phase_id省略で工程追加。初稿の終了日は作品目標と共通',
      {
        ...write,
        phase_id: key.optional(),
        title,
        start_on: date.nullable(),
        end_on: date.nullable(),
        completed: z.boolean().optional(),
        position: z.number().int().positive().optional(),
      },
    ],
    save_task: [
      '工程の個別タスクを追加・更新。週間計画には含めない',
      {
        ...write,
        phase_id: key,
        task_id: key.optional(),
        title,
        due_on: date.nullable(),
        done_on: date.nullable(),
      },
    ],
    save_group: [
      '初稿の週を追加・更新。期間重複可',
      { ...write, group_id: key.optional(), ...period, title },
    ],
    assign_scenes: [
      '未確定週への割り当て変更。group_id=nullで未割り当て。持ち越しは別操作',
      { ...write, scene_ids: z.array(key).min(1), group_id: key.nullable() },
    ],
    carry_scenes: [
      '終了した週の未完了シーンを選んで後続週へ持ち越す',
      { ...write, scene_ids: z.array(key).min(1), from_id: key, group_id: key },
    ],
    confirm_plan: [
      '当初計画を保存。cancel=trueは初回執筆前の手動確定のみ取消可',
      { ...write, cancel: z.boolean().optional() },
    ],
    correct_activity_date: [
      '実績1件の実施日を訂正。初稿完了の場合は持ち越しも再計算',
      { ...write, activity_id: key, date },
    ],
    finish_draft: ['全シーン初稿完了後に初回完成日を登録', { ...write, date }],
    redistribute: [
      '選択した将来の週の未着手分を均等再配分、または未割当のみ補充。preview=trueで差分確認',
      {
        ...write,
        group_ids: z.array(key).min(1),
        mode: z.enum(['even', 'fill']),
        preview: z.boolean(),
      },
    ],
  }
}
export function planQueries(q, w) {
  return [
    ...['plan_phases', 'plan_groups', 'plan_tasks', 'plan_assignments'].map((t) =>
      q('SELECT * FROM ' + t + ' WHERE work_id=? AND deleted_at IS NULL ORDER BY position,id', w),
    ),
    q(
      'SELECT id,body,scene_id,kind,performed_on,delta FROM activities WHERE work_id=? AND deleted_at IS NULL ORDER BY rowid',
      w,
    ),
  ]
}
const shift = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
const within = (d, g) => d >= g.start_on && d <= g.end_on
const total = (rows) => rows.reduce((n, e) => n + e.delta, 0)
const lookup = (rows, id) => rows.find((r) => r.id === id) ?? fail('対象が見つかりません')
export function planContext({ extra, work, items, now }) {
  const [phases, groups, tasks, assignments, events] = extra.map((r) => r.results)
  const today = new Date(Date.parse(now) + 9 * 3600000).toISOString().slice(0, 10)
  const draft = phases.find((p) => p.kind === 'draft')
  if (draft) draft.end_on = work.draft_target_on
  const baseline = draft?.baseline ? JSON.parse(draft.baseline) : null
  const started = new Set(
    events.filter((e) => e.kind === 'writing' || e.kind === 'draft_done').map((e) => e.scene_id),
  )
  const scenes = items
    .filter((s) => s.type === 'scene')
    .map((s, i) => ({
      id: s.id,
      title: s.title || 'シーン ' + (i + 1),
      chapter_id: s.chapter_id,
      words: s.words,
      started: started.has(s.id),
      done: s.draft_done,
      prepared: s.prepared,
    }))
  const current = (id) => assignments.find((r) => r.scene_id === id && !r.closed_at)
  const manual = assignments.some((r) => !r.closed_at && r.work_order != null)
  if (manual)
    scenes.sort(
      (a, b) => (current(a.id)?.work_order ?? Infinity) - (current(b.id)?.work_order ?? Infinity),
    )
  const lastDone = new Map()
  for (const e of events) if (e.kind === 'draft_done') lastDone.set(e.scene_id, e.performed_on)
  const weeks = groups.map((g) => {
    const rows = assignments
      .filter(
        (r) =>
          r.group_id === g.id && (!r.closed_at || ['carry', 'late', 'deleted'].includes(r.reason)),
      )
      .map((r) => {
        const s = scenes.find((s) => s.id === r.scene_id) ?? JSON.parse(r.snapshot)
        const day = lastDone.get(s.id)
        const done =
          r.reason === 'late' ||
          (r.reason === 'deleted'
            ? JSON.parse(r.snapshot).done
            : !r.closed_at && s.done && (!day || day <= g.end_on))
        return { ...s, done, closed: !!r.closed_at, carried: !!r.previous_id, reason: r.reason }
      })
    rows.sort(
      (a, b) => scenes.findIndex((s) => s.id === a.id) - scenes.findIndex((s) => s.id === b.id),
    )
    return {
      ...g,
      final: !!g.finalized_at || today > g.end_on,
      rows,
      done: rows.filter((s) => s.done).length,
    }
  })
  const days = new Map()
  for (const e of events) {
    const day = days.get(e.performed_on) ?? { date: e.performed_on, net: 0, growth: 0 }
    day.net += e.delta
    day.growth += Math.max(0, e.delta)
    days.set(day.date, day)
  }
  const view = {
    work,
    today,
    activities: events.slice().reverse(),
    baseline,
    phases,
    tasks,
    weeks,
    manual,
    scenes,
    unassigned: scenes.filter((s) => !current(s.id) && !s.done),
    done: scenes.filter((s) => s.done).length,
    days: [...days.values()].sort((a, b) => b.date.localeCompare(a.date)),
    net: total(events),
  }
  return { view, draft, groups, assignments, current, events }
}
export function planWrites({ ctx, name, a, q, now, writes, events, item, adjustment }) {
  const { view, draft, groups, assignments, current } = ctx
  const { work, weeks, scenes, phases, tasks, today, baseline } = view,
    w = work.id
  const push = (sql, ...args) => writes.push(q(sql, ...args))
  function insert(table, fields) {
    const row = { id: uid(), work_id: w, ...fields }
    push(
      'INSERT INTO ' +
        table +
        ' (' +
        Object.keys(row).join(',') +
        ') VALUES (' +
        Object.keys(row)
          .map(() => '?')
          .join(',') +
        ')',
      ...Object.values(row),
    )
    return row.id
  }
  function change(table, id, fields) {
    push(
      'UPDATE ' +
        table +
        ' SET ' +
        Object.keys(fields)
          .map((k) => k + '=?')
          .join(',') +
        ',revision=revision+1,updated_at=? WHERE work_id=? AND id=?',
      ...Object.values(fields),
      now,
      w,
      id,
    )
  }
  function requireDraft() {
    if (!draft) fail('制作工程を作成してください')
  }
  function seed() {
    if (phases.length) fail('既に工程があります')
    return ['執筆準備', '初稿執筆', '推敲', '最終確認'].map((title, i) =>
      insert('plan_phases', {
        kind: ['prep', 'draft', 'revision', 'final'][i],
        title,
        position: i + 1,
      }),
    )[1]
  }
  function freeze(method) {
    requireDraft()
    if (baseline) fail('当初計画は確定済みです')
    change('plan_phases', draft.id, {
      baseline: JSON.stringify({
        method,
        at: now,
        deadline: work.deadline,
        target: work.draft_target_on,
        phases: phases.map(({ id, title, start_on, end_on }) => ({ id, title, start_on, end_on })),
        weeks: weeks.map((g) => ({
          id: g.id,
          name: g.name,
          start_on: g.start_on,
          end_on: g.end_on,
          count: g.rows.length,
        })),
      }),
    })
  }
  function assign(s, group_id, previous_id = null, work_order = null) {
    insert('plan_assignments', {
      group_id,
      scene_id: s.id,
      previous_id,
      work_order,
      position: scenes.indexOf(s) + 1,
    })
  }
  function close(r, s, reason) {
    change('plan_assignments', r.id, { closed_at: now, reason, snapshot: JSON.stringify(s) })
  }
  function move(s, gid) {
    const r = current(s.id)
    if (r?.previous_id || s.done || (r && lookup(weeks, r.group_id).final))
      fail('完了・確定・持ち越し分は移動できません')
    if (r && gid) change('plan_assignments', r.id, { group_id: gid })
    else if (r) close(r, s, 'removed')
    else if (gid) assign(s, gid, null, view.manual ? scenes.indexOf(s) + 1 : null)
  }
  for (const g of weeks)
    if (g.final && !g.finalized_at) change('plan_groups', g.id, { finalized_at: now })
  if (name === 'edit_scene' || name === 'trash_item') {
    if (item.type !== 'scene') return
    const s = lookup(scenes, item.id),
      r = current(s.id)
    if (name === 'trash_item') {
      if (r) close(r, s, lookup(weeks, r.group_id).final ? 'deleted' : 'removed')
      return
    }
    if (
      !baseline &&
      draft &&
      events.some(([k]) => k === 'draft_done' || (k === 'writing' && !s.done))
    )
      freeze('auto')
    if (r?.previous_id && events.some(([k]) => k === 'draft_done')) reconcile(s, r, a.date)
    return
  }
  function reconcile(s, latest, date) {
    const chain = [latest]
    while (chain[0].previous_id) chain.unshift(lookup(assignments, chain[0].previous_id))
    // Overlapping periods belong to the current assignment when both contain the date.
    let i = chain.findLastIndex((r) => within(date, lookup(groups, r.group_id)))
    if (i < 0) i = chain.length - 1
    chain.forEach((r, k) => {
      if (k < i) change('plan_assignments', r.id, { reason: 'carry' })
      else if (k > i) close(r, s, 'cancelled')
      else if (k === chain.length - 1)
        change('plan_assignments', r.id, { closed_at: null, reason: null, snapshot: null })
      else change('plan_assignments', r.id, { reason: 'late' })
    })
  }
  if (name === 'correct_activity_date') {
    const event = lookup(ctx.events, a.activity_id)
    const s = scenes.find((v) => v.id === event.scene_id)
    if (
      event.kind === 'draft_done' &&
      s?.done &&
      ctx.events.filter((e) => e.kind === 'draft_done' && e.scene_id === s.id).at(-1)?.id ===
        event.id
    ) {
      let latest =
        current(s.id) ?? assignments.find((r) => r.scene_id === s.id && r.reason === 'late')
      if (latest) {
        let next
        while (
          (next = assignments.find((r) => r.previous_id === latest.id && r.reason === 'cancelled'))
        )
          latest = next
        if (latest.previous_id) reconcile(s, latest, a.date)
      }
    }
    change('activities', event.id, { performed_on: a.date })
    return { previous_date: event.performed_on }
  }
  if (a.start_on && a.end_on && a.start_on > a.end_on) fail('開始日と終了日を確認してください')
  switch (name) {
    case 'adjust_schedule': {
      // 初稿の終了日は作品側に保存する。画面とMCPが同じ目標日を参照できるようにする。
      for (const { type, id, after } of adjustment.diff) {
        if (type === 'deadline') push('UPDATE works SET deadline=? WHERE id=?', after, w)
        if (type === 'task') change('plan_tasks', id, { due_on: after })
        if (type === 'week') change('plan_groups', id, { start_on: after[0], end_on: after[1] })
        if (type === 'scene') move(lookup(scenes, id), after)
        if (type === 'phase') {
          if (id === draft?.id) push('UPDATE works SET draft_target_on=? WHERE id=?', after[1], w)
          change('plan_phases', id, {
            start_on: after[0],
            end_on: id === draft?.id ? null : after[1],
          })
        }
      }
      return adjustment
    }
    case 'init_plan':
      seed()
      break
    case 'generate_weeks': {
      if (groups.length) fail('既存の週は再配分で調整してください')
      const phase_id = draft?.id ?? seed()
      const n = Math.floor((Date.parse(a.end_on) - Date.parse(a.start_on)) / 604800000) + 1
      const ordered = a.scene_ids?.map((id) => lookup(scenes, id)) ?? scenes
      if (ordered.length !== scenes.length || new Set(ordered).size !== scenes.length)
        fail('全シーンを一度ずつ指定してください')
      change('plan_phases', phase_id, { start_on: a.start_on })
      push('UPDATE works SET draft_target_on=? WHERE id=?', a.end_on, w)
      let k = 0
      for (let i = 0; i < n; i++) {
        const start_on = shift(a.start_on, i * 7)
        const gid = insert('plan_groups', {
          phase_id,
          start_on,
          end_on: i === n - 1 ? a.end_on : shift(start_on, 6),
          position: i + 1,
          name: '第' + (i + 1) + '週',
        })
        const count = Math.floor(ordered.length / n) + Number(i < ordered.length % n)
        for (let j = 0; j < count; j++) {
          const s = ordered[k++]
          insert('plan_assignments', {
            group_id: gid,
            scene_id: s.id,
            position: k,
            work_order: a.scene_ids ? k : null,
          })
        }
      }
      break
    }
    case 'save_phase': {
      const p = a.phase_id ? lookup(phases, a.phase_id) : null
      const fields = {
        title: a.title,
        start_on: a.start_on,
        end_on: p?.kind === 'draft' ? null : a.end_on,
      }
      if (p?.kind === 'draft') push('UPDATE works SET draft_target_on=? WHERE id=?', a.end_on, w)
      if (!p) {
        requireDraft()
        insert('plan_phases', { ...fields, kind: 'extra', position: phases.length + 1 })
        break
      }
      if (a.completed !== undefined) {
        if (
          p.kind !== 'prep' &&
          !(p.kind === 'revision' && !tasks.some((t) => t.phase_id === p.id))
        )
          fail('完了は作業から集計します')
        fields.completed_at = a.completed ? (p.completed_at ?? now) : null
      }
      change('plan_phases', p.id, fields)
      if (a.position) {
        const list = phases.filter((t) => t !== p)
        list.splice(a.position - 1, 0, p)
        list.forEach((t, i) => change('plan_phases', t.id, { position: i + 1 }))
      }
      break
    }
    case 'save_task': {
      lookup(phases, a.phase_id)
      const f = { phase_id: a.phase_id, title: a.title, due_on: a.due_on, done_on: a.done_on }
      if (a.task_id) {
        lookup(tasks, a.task_id)
        change('plan_tasks', a.task_id, f)
      } else insert('plan_tasks', { ...f, position: tasks.length + 1 })
      break
    }
    case 'save_group': {
      requireDraft()
      const fields = { name: a.title, start_on: a.start_on, end_on: a.end_on }
      if (a.group_id) {
        if (lookup(weeks, a.group_id).final) fail('確定した週は変更できません')
        change('plan_groups', a.group_id, fields)
      } else insert('plan_groups', { ...fields, phase_id: draft.id, position: groups.length + 1 })
      break
    }
    case 'assign_scenes':
    case 'carry_scenes': {
      const dest = a.group_id ? lookup(weeks, a.group_id) : null
      if (dest?.final) fail('確定済みの週には移せません')
      if (new Set(a.scene_ids).size !== a.scene_ids.length) fail('シーンが重複しています')
      for (const id of a.scene_ids) {
        const s = lookup(scenes, id)
        if (name === 'assign_scenes') {
          move(s, a.group_id)
          continue
        }
        const from = lookup(weeks, a.from_id),
          r = current(id)
        if (!from.final || r?.group_id !== from.id || s.done || dest.start_on <= from.start_on)
          fail('持ち越し元・先と未完了状態を確認してください')
        close(r, s, 'carry')
        assign(s, dest.id, r.id, r.work_order)
      }
      break
    }
    case 'redistribute': {
      const targets = weeks.filter((g) => a.group_ids.includes(g.id))
      if (
        targets.length !== a.group_ids.length ||
        targets.some((g) => g.start_on <= today || g.final)
      )
        fail('将来の週だけを選択してください')
      const eligible = scenes.filter((s) => {
        const r = current(s.id)
        return (
          !s.words &&
          !s.done &&
          !r?.previous_id &&
          (!r || (a.mode === 'even' && a.group_ids.includes(r.group_id)))
        )
      })
      const counts = targets.map((g) => g.rows.length),
        diff = []
      let k = 0
      const even = targets.flatMap((g, i) =>
        Array(
          Math.floor(eligible.length / targets.length) +
            Number(i < eligible.length % targets.length),
        ).fill(i),
      )
      for (const s of eligible) {
        const i = a.mode === 'even' ? even[k++] : counts.indexOf(Math.min(...counts))
        counts[i]++
        const to = targets[i]
        if (current(s.id)?.group_id === to.id) continue
        diff.push({ id: s.id, title: s.title, to: to.name })
        if (!a.preview) move(s, to.id)
      }
      return { diff }
    }
    case 'confirm_plan':
      if (!a.cancel) freeze('manual')
      else {
        if (
          baseline?.method !== 'manual' ||
          ctx.events.some((e) => ['writing', 'draft_done'].includes(e.kind))
        )
          fail('取消できません')
        change('plan_phases', draft.id, { baseline: null })
      }
      break
    case 'finish_draft':
      if (
        !scenes.length ||
        view.done !== scenes.length ||
        work.draft_completed_on ||
        a.date > today
      )
        fail('全件完了後に初回完成日を登録してください')
      push('UPDATE works SET draft_completed_on=? WHERE id=?', a.date, w)
  }
}

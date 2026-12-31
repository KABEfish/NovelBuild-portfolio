import assert from 'node:assert/strict'

// READMEの期間を実行日からの相対日付に置き換えて、毎回同じ条件で比較する。
export async function demoGantt({ ui, chat, args, write, day, work_id }) {
  const read = () => ui('get_plan', { work_id })
  const [, draft, review, last] = (await read()).phases
  for (const [phase, start, end] of [
    [review, 24, 45],
    [last, 46, 57],
  ]) {
    await write('save_phase', {
      phase_id: phase.id,
      title: phase.title,
      start_on: day(start),
      end_on: day(end),
    })
  }
  await write('confirm_plan', { cancel: false })
  const before = await read()
  const rows = []
  let proposal
  for (const follow of ['keep', 'shift', 'fit']) {
    const request = {
      ...args(),
      operations: [
        { type: 'deadline', date: day(57) },
        { type: 'phase', id: draft.id, end_on: day(30), follow },
      ],
    }
    const preview = await chat('adjust_schedule', { ...request, preview: true })
    const period = (p) =>
      preview.diff.find((x) => x.type === 'phase' && x.id === p.id)?.after ?? [p.start_on, p.end_on]
    const dates = before.phases.slice(1).map(period)
    const expected = {
      keep: [
        [24, 45],
        [46, 57],
      ],
      shift: [
        [31, 52],
        [53, 64],
      ],
      fit: [
        [31, 47],
        [48, 57],
      ],
    }
    assert.deepEqual(dates, [[day(-7), day(30)], ...expected[follow].map((pair) => pair.map(day))])
    if (follow === 'shift') assert.ok(preview.warnings.some((w) => w.includes('締切')))
    rows.push({
      方式: follow,
      初稿終了: dates[0][1],
      推敲: dates[1].join('〜'),
      最終確認: dates[2].join('〜'),
      締切: day(57),
    })
    if (follow === 'fit') proposal = { ...request, preview: false, confirm: preview.token }
  }
  console.table(rows)
  assert.deepEqual(await read(), before)
  // このローカル実演では再配分案を自動選択。本体では本人が確認してから保存する。
  const saved = await chat('adjust_schedule', proposal)
  const after = await read()
  assert.deepEqual(
    after.phases.slice(1).map((p) => [p.start_on, p.end_on]),
    [
      [day(-7), day(30)],
      [day(31), day(47)],
      [day(48), day(57)],
    ],
  )
  assert.equal(after.work.deadline, day(57))
  assert.deepEqual(after.baseline, before.baseline)
  await ui('undo_latest', { ...args(), revision: saved.revision, change_id: proposal.operation_id })
  const restored = await read()
  assert.deepEqual(
    restored.phases.map((p) => [p.start_on, p.end_on]),
    before.phases.map((p) => [p.start_on, p.end_on]),
  )
  assert.equal(restored.work.deadline, before.work.deadline)
  console.log('MCPで再配分案を保存し、画面用APIで当初計画の保持と取り消しを確認しました。')
}

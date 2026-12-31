import { columns } from './columns.mjs'
export const order = [
  'works',
  'changes',
  'chapters',
  'scenes',
  'scene_steps',
  'characters',
  'beats',
  'scene_characters',
  'scene_beats',
  'plan_phases',
  'plan_groups',
  'plan_tasks',
  'plan_assignments',
  'activities',
]

// Within the guarded D1 batch, temporarily collect the affected tables.
// Persist only changed rows, including secondary writes from the same operation.
export function capture(q, touched, w, op) {
  const before = [],
    after = []
  for (const table of order) {
    if (table === 'changes' || !touched.has(table)) continue
    const row = 'json_object(' + columns[table].map((k) => "'" + k + "',t." + k).join(',') + ')'
    const scope = table === 'works' ? 't.id' : 't.work_id'
    const path = "'$.delta." + table + "'"
    before.push(
      q(
        'UPDATE changes SET before_json=json_set(before_json,' +
          path +
          ',json((SELECT json_group_object(t.id,' +
          row +
          ') FROM ' +
          table +
          ' t WHERE ' +
          scope +
          '=?))) WHERE id=?',
        w,
        op,
      ),
    )
    const prev = 'json_extract(c.before_json,' + path + " || '.' || t.id)"
    const sql =
      "SELECT json_group_array(json_object('before',json(old),'after',json(new))) FROM (SELECT " +
      prev +
      ' AS old,' +
      row +
      ' AS new FROM ' +
      table +
      ' t JOIN changes c ON c.id=? WHERE ' +
      scope +
      '=? AND ' +
      prev +
      ' IS NOT ' +
      row +
      ')'
    after.push(
      q(
        'UPDATE changes SET before_json=json_set(before_json,' +
          path +
          ',json((' +
          sql +
          '))) WHERE id=?',
        op,
        w,
        op,
      ),
    )
  }
  return { before, after }
}

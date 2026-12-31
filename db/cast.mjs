import { z } from 'zod/v4'
import { WorkError } from './works.mjs'
const fail = (m) => {
  throw new WorkError(m)
}
export function castDefinitions({ base, write, target, key }) {
  const name = z.string().trim().min(1).max(500)
  const short = z.string().max(1000).optional()
  const long = z.string().max(30000).optional()
  const fields = { name, reading: short, aliases: short, role: short, profile: long, memo: long }
  const scene_ids = z.array(key).optional()
  return {
    get_cast: [
      '人物一覧と登場シーンを掲載順で取得。character_idで逆引き、scene_idで登場人物を絞り込み。未登録は登場なしを意味しない',
      { ...base, character_id: key.optional(), scene_id: key.optional() },
    ],
    add_character: [
      '人物を登録。名前必須。同名可。scene_idsで登場シーンを指定可能',
      { ...write, ...fields, scene_ids },
    ],
    edit_character: [
      '人物IDで部分編集。scene_ids指定時は関連を全置換、空配列で全解除、省略で維持',
      { ...target, patch: z.strictObject(fields).partial().optional(), scene_ids },
    ],
    set_scene_cast: [
      'idにシーンIDを指定し、登場人物をcharacter_idsの一覧で置換。空配列で解除',
      { ...target, character_ids: z.array(key) },
    ],
    trash_character: ['確認後に人物をゴミ箱へ移す。シーンは保持', target],
    restore_character: ['人物を関連ごと復元', target],
  }
}
export function castQueries(q, w) {
  return [
    q('SELECT * FROM characters WHERE work_id=? ORDER BY name,id', w),
    q(
      'SELECT character_id,scene_id FROM scene_characters WHERE work_id=? AND deleted_at IS NULL',
      w,
    ),
  ]
}
export function castView(items, [people, links], filter = {}) {
  const characters = people.results
    .filter((p) => !p.deleted_at)
    .map((p) => ({ ...p, scene_ids: [] }))
  const byId = new Map(characters.map((p) => [p.id, p]))
  const chapters = new Map(
    items.filter((i) => i.type === 'chapter').map((i) => [i.id, i.title || '章 ' + i.position]),
  )
  const scenes = items
    .filter((i) => i.type === 'scene')
    .map((s, index) => ({
      id: s.id,
      title: s.title || 'シーン ' + (index + 1),
      chapter: chapters.get(s.chapter_id) ?? null,
      character_ids: [],
    }))
  const byScene = new Map(scenes.map((s) => [s.id, s]))
  for (const l of links.results) {
    const scene = byScene.get(l.scene_id)
    if (scene && byId.has(l.character_id)) scene.character_ids.push(l.character_id)
  }
  for (const s of scenes) for (const id of s.character_ids) byId.get(id).scene_ids.push(s.id)
  const c = filter.character_id,
    s = filter.scene_id
  if (c && s) fail('人物またはシーンのどちらかを指定してください')
  if ((c && !byId.has(c)) || (s && !byScene.has(s))) fail('対象が見つかりません')
  return {
    characters: c
      ? [byId.get(c)]
      : s
        ? characters.filter((p) => p.scene_ids.includes(s))
        : characters,
    scenes: s ? [byScene.get(s)] : c ? scenes.filter((r) => r.character_ids.includes(c)) : scenes,
    trash:
      c || s
        ? []
        : people.results.filter((p) => p.deleted_at).map(({ id, name }) => ({ id, name })),
  }
}
export function castWrites({ q, a, id, now, name, writes, active, extra: [people, links] }) {
  const w = a.work_id,
    byScene = name === 'set_scene_cast'
  const list = byScene ? active.filter((r) => r.type === 'scene') : people.results
  const item = list.find((r) => r.id === id)
  if (a.id && (!item || !!item.deleted_at !== (name === 'restore_character')))
    fail('対象が見つかりません')
  const selected = byScene ? a.character_ids : a.scene_ids
  const candidates = byScene
    ? people.results.filter((p) => !p.deleted_at)
    : active.filter((r) => r.type === 'scene')
  const valid = new Set(candidates.map((r) => r.id))
  const source = byScene ? 'scene_id' : 'character_id',
    dest = byScene ? 'character_id' : 'scene_id'
  const previous = links.results
    .filter((l) => l[source] === id && valid.has(l[dest]))
    .map((l) => l[dest])
  if (name === 'add_character') {
    writes.push(
      q(
        'INSERT INTO characters(id,work_id,name,reading,aliases,role,profile,memo,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
        id,
        w,
        a.name,
        a.reading ?? '',
        a.aliases ?? '',
        a.role ?? '',
        a.profile ?? '',
        a.memo ?? '',
        now,
        now,
      ),
    )
  } else if (!byScene) {
    const patch =
      name === 'edit_character'
        ? (a.patch ?? {})
        : { deleted_at: name === 'trash_character' ? now : null }
    const keys = Object.keys(patch)
    if (!keys.length && !selected) fail('変更項目を指定してください')
    const sets = [...keys.map((k) => k + '=?'), 'updated_at=?', 'revision=revision+1']
    writes.push(
      q(
        'UPDATE characters SET ' + sets.join(',') + ' WHERE work_id=? AND id=?',
        ...Object.values(patch),
        now,
        w,
        id,
      ),
    )
  }
  if (selected) {
    const next = new Set(selected)
    if (next.size !== selected.length || selected.some((k) => !valid.has(k)))
      fail('関連先に重複、別作品、または削除済みの項目があります')
    // Preserve hidden links to trashed items until they can be restored.
    for (const other of previous)
      if (!next.has(other))
        writes.push(
          q(
            'UPDATE scene_characters SET deleted_at=?,updated_at=?,revision=revision+1 WHERE work_id=? AND ' +
              source +
              '=? AND ' +
              dest +
              '=?',
            now,
            now,
            w,
            id,
            other,
          ),
        )
    for (const other of selected)
      if (!previous.includes(other))
        writes.push(
          q(
            'INSERT INTO scene_characters(id,work_id,scene_id,character_id,created_at,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(scene_id,character_id) DO UPDATE SET deleted_at=NULL,updated_at=excluded.updated_at,revision=revision+1',
            crypto.randomUUID(),
            w,
            byScene ? id : other,
            byScene ? other : id,
            now,
            now,
          ),
        )
  }
  return { item: item ?? null, previous }
}

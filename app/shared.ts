export type Preferences = {
  series?: string
  genre?: string
  folder?: string
  notion?: string
  tags?: string[]
  story_start?: string
  revision_enabled?: boolean
  tabs?: string[]
}
export type Work = {
  id: string
  title: string
  revision: number
  settings: Preferences
  stage: string | null
  active: boolean
  archived_at: string | null
  deleted_at: string | null
  deadline: string | null
  deadline_title: string | null
  draft_target_on: string | null
  draft_completed_on: string | null
  completed_on: string | null
  logline: string | null
  memo: string | null
  goal: number | null
  beats_enabled: boolean
  words: number
}
export const tabs = ['manuscript', 'plot', 'people', 'plan', 'activity', 'history', 'settings']
export const titles: Record<string, string> = {
  dashboard: 'ホーム',
  works: '本棚',
  home: '作品ホーム',
  manuscript: '章・シーン',
  plot: 'プロット',
  people: '登場人物',
  plan: '制作計画',
  activity: '活動記録・KPI',
  history: '履歴と復元',
  settings: '作品設定',
}
export const today = () => new Date(Date.now() + 32400000).toISOString().slice(0, 10)
export const workId = () => new URLSearchParams(location.search).get('work') ?? ''
export function link(tab: string, id = '') {
  if (tab === 'dashboard') return '/'
  const view = tab === 'people' || tab === 'plot'
  return (
    '/' +
    (view ? 'manuscript' : tab) +
    (id && tab !== 'works' ? '?work=' + encodeURIComponent(id) + (view ? '&view=' + tab : '') : '')
  )
}
export async function rpc<T>(name: string, args: object): Promise<T> {
  const res = await fetch('/api/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: 1,
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  const { result } = (await res.json()) as {
    result?: { content: { text: string }[]; isError?: boolean }
  }
  if (!result) throw Error('通信結果を確認できません。再読込してください')
  const text = result.content[0].text
  if (result.isError) throw Error(text)
  return JSON.parse(text)
}
export function context(id: string, view?: string) {
  const u = new URL(location.href)
  if (id) u.searchParams.set('work', id)
  else u.searchParams.delete('work')
  if (view) u.searchParams.set('view', view)
  else u.searchParams.delete('view')
  window.history.replaceState(window.history.state, '', u)
  window.dispatchEvent(new Event('work-context'))
}

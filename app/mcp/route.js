import { historyTools, historyCommand } from '../../db/history.mjs'
import { manuscriptTools, manuscriptCommand } from '../../db/manuscript.mjs'
import { workTools, workCommand, WorkError } from '../../db/works.mjs'
// Local demo: inject the D1 binding instead of importing the production environment.
const catalog = [...workTools, ...historyTools, ...manuscriptTools]
export async function POST(req, env) {
  const screen = new URL(req.url).pathname.startsWith('/api/')
  const { method, id, params } = await req.json()
  const reply = (result) => Response.json({ jsonrpc: '2.0', id, result })
  if (method === 'server/discover')
    return reply({ supportedVersions: ['2026-07-28'], capabilities: { tools: {} } })
  if (method === 'tools/list') {
    if (!screen) console.info('NovelBuild MCP tools/list', catalog.length)
    return reply({ tools: catalog })
  }
  if (method !== 'tools/call')
    return Response.json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Unknown method' } })
  const send = (text, isError = false) => reply({ content: [{ type: 'text', text }], isError })
  try {
    const db = env.DB
    const history = historyTools.some((t) => t.name === params.name)
    const manuscript = manuscriptTools.some((t) => t.name === params.name)
    if (history || manuscript || workTools.some((t) => t.name === params.name)) {
      const source = screen ? 'screen' : 'mcp'
      return send(
        JSON.stringify(
          await (history ? historyCommand : manuscript ? manuscriptCommand : workCommand)(
            db,
            source,
            params.name,
            params.arguments ?? {},
          ),
        ),
      )
    }
    return send('未対応のツールです。ツール一覧を更新してください。', true)
  } catch (e) {
    if (e instanceof WorkError) return send(e.message, true)
    return send(
      /^[一-龠ぁ-んァ-ン]/.test(e.message)
        ? e.message
        : '保存状態を確認できません。再読込してください',
      true,
    )
  }
}

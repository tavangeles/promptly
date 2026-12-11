import type { EngineInterface } from 'claude-code'

// The project as the assistant sees it, for a rewrite that cannot follow the
// conversation (a fresh session, or after /clear): the instruction
// files loaded (CLAUDE.md and the like), the skills' names and the tools.
// A rewrite that follows the conversation has all of this already.
const FILE_CHARS = 8000
const ALL_CHARS = 24_000
const TOOL_CHARS = 160
const MAX_MCP = 100

// Built once and kept a few minutes: every rewrite in a burst sends the same
// text (which the prompt cache then finds), and a tool server that connects
// later, or an edited instruction file, is picked up after.
const KEEP_MS = 5 * 60_000
let kept: { root: string; at: number; text: string } | undefined

const firstSentence = (text: string) => {
  const one = text.replace(/\s+/g, ' ').trim()
  const end = one.search(/[.!?](\s|$)/)
  const cut = end >= 0 ? one.slice(0, end + 1) : one

  return cut.length > TOOL_CHARS ? `${cut.slice(0, TOOL_CHARS - 1)}…` : cut
}

async function toolList($: EngineInterface): Promise<string> {
  const all = await $.tool.list().catch(() => [])
  const own = all.filter(t => !t.mcp).map(t => `- ${t.name}: ${firstSentence(t.description)}`)
  const mcp = all.filter(t => t.mcp).slice(0, MAX_MCP).map(t => t.name)

  return [own.join('\n'), mcp.length > 0 ? `Connected tools: ${mcp.join(', ')}` : ''].filter(Boolean).join('\n')
}

export async function projectContext($: EngineInterface): Promise<string> {
  // Kept per project: a session that moves to another one must not carry
  // the last one's instructions with it.
  const root = await $.session.root().catch(() => '')

  if (kept && kept.root === root && Date.now() - kept.at < KEEP_MS) {
    return kept.text
  }

  const text = await build($)

  // Nothing built (a read that failed) is not kept: the next call tries again.
  if (text) {
    kept = { root, at: Date.now(), text }
  }

  return text
}

async function build($: EngineInterface): Promise<string> {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => undefined)
    const breakdown = usage?.context.breakdown
    const blocks: string[] = []
    let left = ALL_CHARS

    for (const file of breakdown?.memoryFiles ?? []) {
      if (left <= 0) {
        break
      }

      const text = await $.fs.read(file.path).catch(() => '')
      const cut = text.slice(0, Math.min(FILE_CHARS, left))

      if (cut.trim()) {
        blocks.push(`<instructions path="${file.path}">\n${cut}\n</instructions>`)
        left -= cut.length
      }
    }

    const skills = (breakdown?.skills?.skillFrontmatter ?? []).map(s => s.name)
    const toolText = await toolList($)

    return [
      blocks.join('\n\n'),
      skills.length > 0 ? `<skills>\n${skills.join(', ')}\n</skills>` : '',
      toolText ? `<tools>\n${toolText}\n</tools>` : '',
    ]
      .filter(Boolean)
      .join('\n\n')
  } catch {
    return ''
  }
}

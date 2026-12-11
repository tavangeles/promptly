import type { EngineInterface } from 'claude-code'

// What Promptly remembers, per project (the session's root folder): what the
// person asked for in Refine, and their answers to its questions, so the same
// question is not asked twice. Kept in $.store under one key.
const MEMORY_KEY = 'memory'
const MAX_STYLE = 8
const MAX_ANSWERS = 10
const MAX_PROJECTS = 30

export type Answer = { q: string; a: string }
type Project = { style: string[]; answers: Answer[]; at: number }
type Memory = Record<string, Project>

const asProject = (value: unknown): Project => {
  const one = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const style = Array.isArray(one.style) ? one.style.filter(s => typeof s === 'string') : []
  const answers = Array.isArray(one.answers)
    ? one.answers.filter(
        (a): a is Answer => !!a && typeof a === 'object' && typeof a.q === 'string' && typeof a.a === 'string',
      )
    : []

  return { style, answers, at: typeof one.at === 'number' ? one.at : 0 }
}

async function readAll($: EngineInterface): Promise<Memory> {
  const kept = await $.store.get(MEMORY_KEY)

  return kept && typeof kept === 'object'
    ? Object.fromEntries(Object.entries(kept as Record<string, unknown>).map(([k, v]) => [k, asProject(v)]))
    : {}
}

function root($: EngineInterface) {
  return $.session.root().catch(() => '')
}

export async function readMemory($: EngineInterface): Promise<Project> {
  const here = await root($)

  // No project known: nothing is read, so one project's memory never reaches another.
  return asProject(here ? (await readAll($))[here] : undefined)
}

async function change($: EngineInterface, fn: (p: Project) => Project) {
  const all = await readAll($)
  const here = await root($)

  if (!here) {
    return
  }

  all[here] = { ...fn(asProject(all[here])), at: Date.now() }
  const kept = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_PROJECTS)
  await $.store.set(MEMORY_KEY, Object.fromEntries(kept))
}

export async function rememberStyle($: EngineInterface, wish: string) {
  const text = oneLine(wish)

  if (text) {
    await change($, p => ({
      ...p,
      style: [...p.style.filter(one => one.toLowerCase() !== text.toLowerCase()), text].slice(-MAX_STYLE),
    }))
  }
}

const oneLine = (text: string) => masked(text.replace(/\s+/g, ' ').trim()).slice(0, 200)

export async function rememberAnswers($: EngineInterface, given: Answer[]) {
  if (given.length > 0) {
    await change($, p => ({
      ...p,
      answers: [
        ...p.answers.filter(one => !given.some(g => g.q.toLowerCase() === one.q.toLowerCase())),
        // Kept on one line and masked: a question may quote the conversation.
        ...given.map(g => ({ q: oneLine(g.q), a: oneLine(g.a) })),
      ].slice(-MAX_ANSWERS),
    }))
  }
}

/** This project's memory as numbered lines, Refine wishes first, then answers. */
export const listMemory = (p: Project) => [
  ...p.style.map(one => `Refine: ${one}`),
  ...p.answers.map(one => `Answered: ${one.q} ${one.a}`),
]

/** Forgets item `n` (1-based, as listMemory numbers it), or all of this project's when absent. */
export async function forget($: EngineInterface, n?: number): Promise<string> {
  const p = await readMemory($)
  const count = p.style.length + p.answers.length

  if (n === undefined) {
    await change($, () => ({ style: [], answers: [], at: 0 }))

    return count > 0 ? `Forgot all ${count} things remembered for this project.` : 'Nothing is remembered for this project.'
  }

  if (!Number.isInteger(n) || n < 1 || n > count) {
    return count > 0 ? `There is no item ${n}: pick 1 to ${count} (/improve lists them).` : 'Nothing is remembered for this project.'
  }

  const gone = listMemory(p)[n - 1]
  await change($, q =>
    n <= q.style.length
      ? { ...q, style: q.style.filter((_, i) => i !== n - 1) }
      : { ...q, answers: q.answers.filter((_, i) => i !== n - 1 - q.style.length) },
  )

  return `Forgot: ${gone}`
}

// Earlier chats: what the person typed in this project's last few sessions,
// so a rewrite in a fresh session, or a question, knows what they have been
// working on. Tagged blocks (pastes the transcript marks as such, command
// output, reminders) and compaction summaries are left out; a paste stored
// inline cannot be told from typing, so each prompt is cut short and has
// email addresses, phone numbers and anything token-like masked before it is
// sent. The last few sessions by time may include one still open beside this
// one. Read once a session.
const EARLIER_SESSIONS = 3
const EARLIER_PROMPTS = 6
const EARLIER_PROMPT_CHARS = 240
const EARLIER_CHARS = 2400
const ROW_CHARS = 50_000
const MASK_CHARS = 2000
const TAGS = 'pasted_content|system-reminder|local-command-[\\w-]+|command-[\\w-]+|task-notification|bash-[\\w-]+'
const TAGGED = new RegExp(`<(${TAGS})\\b[^>]*>[\\s\\S]*?<\\/\\1>`, 'g')
// A block the cut below left without its closing tag: all of it, to the end.
const CUT_OPEN = new RegExp(`<(?:${TAGS})\\b[^>]*>[\\s\\S]*$`)

let earlier: { path: string; text: string } | undefined

// What is masked: email addresses, phone numbers, key=value secrets, and
// long unbroken runs of letters and digits (API keys, tokens, hashes).
const asPhone = (found: string) => ((found.match(/\d/g)?.length ?? 0) >= 9 ? '[phone]' : found)
const PRIVATE: [RegExp, string | ((found: string) => string)][] = [
  [/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]'],
  [/\b(?:authorization|bearer)\b[\s:=]+(?:bearer\s+)?\S+/gi, '[secret]'],
  [/\b(?:pass(?:word|phrase)?|pwd|secret|token|(?:api[_-]?)?key|auth)\s*[:=]\s*(?:"[^"]*"|'[^']*'|\S+)/gi, '[secret]'],
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, '[token]'],
  [/(?<![\w/])\+?\d[\d ().-]{7,}\d(?![\w/])/g, asPhone],
]

const masked = (text: string) =>
  PRIVATE.reduce((out, [pattern, word]) => (typeof word === 'string' ? out.replace(pattern, word) : out.replace(pattern, word)), text)

/** The person's own words in a transcript row, on one line and masked, or '' when it holds none. */
const ownWords = (text: string) => {
  // Cut before anything is matched: a row can hold a paste of any size, and
  // the patterns here take far longer than its length on a long unbroken run,
  // which would hold up every plugin's presses meanwhile.
  const row = text.slice(0, ROW_CHARS).replace(TAGGED, ' ')
  const shown = text.length > ROW_CHARS ? row.replace(CUT_OPEN, ' ') : row
  const plain = masked(shown.replace(/\s+/g, ' ').trim().slice(0, MASK_CHARS))

  if (!plain || plain.startsWith('This session is being continued') || plain.startsWith('[Request interrupted')) {
    return ''
  }

  return plain.length > EARLIER_PROMPT_CHARS ? `${plain.slice(0, EARLIER_PROMPT_CHARS - 1)}…` : plain
}

export async function earlierChats($: EngineInterface): Promise<string> {
  try {
    const { transcriptPath } = await $.session.info()

    if (!transcriptPath) {
      return ''
    }

    if (earlier?.path === transcriptPath) {
      return earlier.text
    }

    const cut = Math.max(transcriptPath.lastIndexOf('/'), transcriptPath.lastIndexOf('\\'))
    const own = transcriptPath.slice(cut + 1)
    const files = (await $.fs.list(transcriptPath.slice(0, cut)))
      .filter(one => one.kind === 'file' && one.name.endsWith('.jsonl') && one.name !== own)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, EARLIER_SESSIONS)
    const blocks: string[] = []

    for (const file of files) {
      const rows = await $.session.messages({ id: file.name.slice(0, -'.jsonl'.length) }).catch(() => undefined)

      if (!Array.isArray(rows)) {
        continue
      }

      const said = rows
        .filter(row => row.role === 'user' && !row.toolResults?.length && !row.name)
        .map(row => ownWords(row.text))
        .filter(Boolean)
        .slice(-EARLIER_PROMPTS)

      if (said.length > 0) {
        const day = new Date(file.mtimeMs).toISOString().slice(0, 10)
        blocks.push(`Session last active ${day}:\n${said.map(one => `- ${one}`).join('\n')}`)
      }
    }

    const text = blocks.join('\n\n').slice(0, EARLIER_CHARS)
    earlier = { path: transcriptPath, text }

    return text
  } catch {
    return ''
  }
}

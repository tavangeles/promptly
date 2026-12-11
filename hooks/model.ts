import { atom, read } from 'claude-code'
import type { EngineInterface, ModelCompleteResult } from 'claude-code'

import type { PromptSettings } from '../types'
import { IMPROVE } from './improve'
import { earlierChats, readMemory } from './memory'
import { projectContext } from './project'
import { MARKER_RULE, untagged } from './protect'
import {
  CONTEXT_RULE,
  GATE_SCHEMA,
  LENGTH_RULES,
  earlierRule,
  gateSystem,
  memoryRule,
  projectRule,
  replySchema,
  shapeRule,
  rulesFor,
  type Kind,
} from './rules'
import { DEFAULTS } from './settings'

const settings = atom({ plugin: 'prompt-tools', key: 'settings' } as const, DEFAULTS, { shape: 'settings-3' })

export type Question = { question: string; header?: string; options: string[] }
export type Reply =
  | { prompt: string; changes?: string }
  | { questions: Question[] }
  | { clear: true }
  | { why: string }

const TIMEOUT_MS = 90_000
const LIMITS = { maxTokens: 4000, timeoutMs: TIMEOUT_MS }

const asQuestions = (value: unknown, max: number): Question[] => {
  if (!Array.isArray(value)) {
    return []
  }

  const out: Question[] = []

  for (const one of value) {
    if (one && typeof one.question === 'string' && one.question.trim()) {
      const header = typeof one.header === 'string' && one.header.trim() ? one.header.trim().slice(0, 12) : undefined
      out.push({
        question: one.question.trim(),
        ...(header ? { header } : {}),
        options: Array.isArray(one.options)
          ? one.options.filter((o: unknown) => typeof o === 'string' && o.trim()).slice(0, 4)
          : [],
      })
    }
  }

  // The dialog pads fewer than two options with Yes and No, which would not
  // answer "Which page?": such a question is left out.
  return out.filter(q => q.options.length >= 2).slice(0, max)
}

const asObject = (text: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(text)

    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

// A JSON object, or the one found between the text's first { and last };
// a bare number, string or list is no reply.
const asJson = (text: string): Record<string, unknown> | undefined => {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')

  return asObject(text) ?? (start >= 0 && end > start ? asObject(text.slice(start, end + 1)) : undefined)
}

// Whether a JSON object is a reply at all: it names one of the reply's own keys.
const isReplyShape = (data: Record<string, unknown> | undefined) =>
  !!data && ('prompt' in data || 'questions' in data || 'kind' in data || 'clear' in data)

// The model's reply read as one of its shapes. The schema holds the reply to
// one JSON shape; a host that could not use it may send prose, which for a
// rewrite is taken as the rewritten prompt and for auto mode's check is no
// answer ("this is already clear" is no rewrite). "Clear" counts for a press
// and for auto mode; after answers or Refine a rewrite is owed.
const parseReply = (raw: string, kind: Kind, s: PromptSettings): Reply => {
  const text = raw.trim()
  const found = asJson(text)
  // Prose that happens to hold some other object is read as prose.
  const data = isReplyShape(found) ? found : undefined

  if (data) {
    if (data.kind === 'clear' || data.clear === true) {
      return kind !== 'plain' ? { clear: true } : { why: 'the model said the draft needs no rewrite' }
    }

    const questions = kind === 'plain' || s.questions === 0 ? [] : asQuestions(data.questions, s.questions)

    if (questions.length > 0 && data.kind !== 'rewrite') {
      return { questions }
    }

    if (typeof data.prompt === 'string' && data.prompt.trim()) {
      const changes =
        typeof data.changes === 'string' && data.changes.trim()
          ? data.changes.trim().split('\n')[0]?.slice(0, 120)
          : undefined

      return changes ? { prompt: data.prompt.trim(), changes } : { prompt: data.prompt.trim() }
    }

    return { why: 'the model sent no rewrite' }
  }

  if (kind === 'auto') {
    return { why: 'the model did not answer in the shape asked' }
  }

  return text ? { prompt: text } : { why: 'the model sent an empty reply' }
}

/** Why a call brought nothing, in words for the person. */
const whyNot = (r: Exclude<ModelCompleteResult, { isAnswered: true }>, stop: AbortController): string => {
  switch (r.reason) {
    case 'aborted':
      return stop.signal.aborted ? 'cancelled' : `timed out after ${TIMEOUT_MS / 1000} s`
    case 'api-error':
      return `API error: ${String(r.error).replace(/_/g, ' ')}${r.status ? ` (${r.status})` : ''}`
    case 'empty-reply':
      return 'the model sent an empty reply'
    default:
      return String((r as { reason: unknown }).reason)
  }
}

const thrown = (error: unknown, stop: AbortController) =>
  stop.signal.aborted
    ? 'cancelled'
    : `the model call failed${error instanceof Error && error.message ? `: ${error.message.slice(0, 120)}` : ''}`

// One model call for Improve. It goes after the session's own conversation
// first (on the session's model, sharing its cache, at low effort), so the
// rewrite knows the project and what was said. Such a call takes no reply
// schema, so the JSON shape is spelled out in its prompt. Where that brings
// no rewrite to read, it goes alone on Improve's own model, with the
// project's instruction files, skills and tools instead, and where the API
// refuses that too, once more in its plainest form. A call that fails
// resolves why, never throws, so no run is left half done. `stop` is this
// run's own Cancel.
export async function complete(
  $: EngineInterface,
  prompt: string,
  kind: Kind,
  stop: AbortController,
  isStrict = false,
): Promise<Reply> {
  // Memory that cannot be read is done without, never a run left hanging.
  const s = await read($, settings).catch(() => DEFAULTS)
  const memory = s.memory ? await readMemory($).catch(() => ({ style: [], answers: [] })) : { style: [], answers: [] }
  const before = s.memory ? await earlierChats($) : ''
  const rules = [
    rulesFor(kind, s, isStrict),
    LENGTH_RULES[s.length],
    before ? earlierRule(before) : '',
    memoryRule(memory.style, memory.answers),
    prompt.includes('\u27E6') ? MARKER_RULE : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  const options = { signal: stop.signal }

  // Alone: held to the reply schema, with what every call repeats first and
  // kept in the prompt cache. `isPlain`: the simplest request there is (one
  // system text, the JSON shape in words, no schema, no cache mark), for
  // when the fuller one was refused.
  const alone = async (isPlain = false) => {
    const project = await projectContext($)
    const fixed = [IMPROVE.system, project ? projectRule(project) : ''].filter(Boolean).join('\n\n')

    return $.model.complete(
      isPlain
        ? { model: IMPROVE.model, system: `${fixed}\n\n${rules}\n\n${shapeRule(kind, s)}`, prompt, ...LIMITS }
        : {
            model: IMPROVE.model,
            system: [{ text: fixed, cache: true }, { text: rules }],
            prompt,
            schema: replySchema(kind, s),
            ...LIMITS,
          },
      options,
    )
  }

  const withConversation = () =>
    $.model.complete(
      {
        from: {},
        effort: 'low',
        prompt: `Set the conversation's task aside for this one reply.\n\n${IMPROVE.system}\n\n${CONTEXT_RULE}\n\n${rules}\n\n${shapeRule(kind, s)}\n\n${prompt}`,
        ...LIMITS,
      },
      options,
    )

  // A busy API or a sign-in problem: another call would be refused the same.
  const isBusy = (r: ModelCompleteResult) =>
    !r.isAnswered && r.reason === 'api-error' && ['rate_limit', 'overloaded', 'authentication_failed'].includes(r.error)

  // A call that brought no rewrite to read, short of the person's Cancel,
  // the time running out or a busy API: the next, simpler call is worth
  // making. An answer counts only as JSON in the reply's own shape: prose
  // that happens to hold some other object ({"port": 3000}) is a miss.
  const isMiss = (r: ModelCompleteResult) =>
    !stop.signal.aborted && (r.isAnswered ? !isReplyShape(asJson(r.text.trim())) : r.reason !== 'aborted' && !isBusy(r))

  let r: ModelCompleteResult

  try {
    // Three tries, each simpler than the last. After the conversation:
    // refused where there is nothing to follow yet (a fresh session, after
    // /clear), and after a long one the session's model may answer the draft
    // or reach for a tool instead of giving the JSON asked for, or the API
    // may refuse the request. Then alone, held to the schema. Then alone and
    // plain, for an API that refuses the schema or the cache mark.
    let wentAlone = false
    r = await withConversation().catch(error => {
      if (stop.signal.aborted) {
        throw error
      }

      wentAlone = true

      return alone()
    })

    if (!wentAlone && isMiss(r)) {
      r = await alone()
    }

    // The plainest form helps only where the request itself was the trouble:
    // a busy API or a sign-in problem would refuse it just the same.
    if (!r.isAnswered && r.reason === 'api-error' && !isBusy(r) && !stop.signal.aborted) {
      r = await alone(true)
    }
  } catch (error) {
    return { why: thrown(error, stop) }
  }

  return r.isAnswered ? parseReply(r.text, kind, s) : { why: whyNot(r, stop) }
}

// Auto mode's first look, on a small fast model with the message alone:
// 'clear' sends it straight on; 'check' goes to the full check, which also
// sees the conversation. A look that fails sends it straight on too.
export async function gate(
  $: EngineInterface,
  draft: string,
  isStrict: boolean,
  stop: AbortController,
): Promise<'clear' | 'check'> {
  try {
    const r = await $.model.complete(
      {
        model: 'haiku',
        effort: 'low',
        system: gateSystem(isStrict),
        prompt: `<message>\n${untagged(draft)}\n</message>`,
        schema: GATE_SCHEMA,
        maxTokens: 64,
        timeoutMs: 15_000,
      },
      { signal: stop.signal },
    )

    // A look that fails (a timeout, a rate limit, a model not on offer)
    // lets the message go: the full check is no fallback for every message.
    if (!r.isAnswered) {
      $.ui.log(`Promptly: auto mode's first look failed (${r.reason}); the message went as typed.`, { to: 'debug' })

      return 'clear'
    }

    return asJson(r.text)?.clear === true ? 'clear' : 'check'
  } catch {
    return 'clear'
  }
}

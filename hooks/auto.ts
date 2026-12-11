import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import { IMPROVE } from './improve'
import { asShown, backInBox, interview, refine, settle, startRun, withAnswers, working } from './flow'
import { complete, gate } from './model'
import { protect } from './protect'
import { ASKING, CHECKING, IDLE, run } from './state'

// Auto mode: a message on its way in is looked at first, and a vague one is
// offered back rewritten, in the engine's question dialog.
const status = atom({ plugin: 'prompt-tools', key: 'status' } as const, IDLE, { shape: 'status-6' })
const toldStrict = atom({ plugin: 'prompt-tools', key: 'toldStrict' } as const, false)

// What the person did with auto mode's last offers. When they mostly send
// their own wording, auto mode turns stricter on its own, and says so once a
// session; offers they take turn it back.
const HISTORY_KEY = 'autoHistory'
type Outcome = 'improved' | 'original' | 'dropped'

async function readHistory($: EngineInterface): Promise<Outcome[]> {
  const kept = await $.store.get(HISTORY_KEY)

  return Array.isArray(kept)
    ? kept.filter((one): one is Outcome => one === 'improved' || one === 'original' || one === 'dropped')
    : []
}

const isStrictFrom = (history: Outcome[]) => history.slice(-5).filter(one => one === 'original').length >= 4

async function record($: EngineInterface, outcome: Outcome) {
  const history = [...(await readHistory($)), outcome].slice(-10)
  await $.store.set(HISTORY_KEY, history)

  if (isStrictFrom(history) && !(await read($, toldStrict))) {
    await update($, toldStrict, () => true)
    $.ui.log(
      'Promptly: you sent your own wording 4 of the last 5 times, so auto mode now steps in only for very vague messages. /improve off turns it off.',
    )
  }
}

// Auto mode leaves a long message alone: a long paste would have to come
// back whole in the rewrite, which is slow, may be cut, and may be changed.
const AUTO_MAX_CHARS = 4000
const AUTO_MAX_LINES = 60

// A message that is not sent: it goes back in the box once the submit is
// over, unless it carries images, which text put back would lose; such a
// message is sent as typed instead (null).
async function notSent($: EngineInterface, draft: string, hasMedia: boolean, label: string, how: string) {
  await update($, status, () => IDLE)

  if (hasMedia) {
    await record($, 'original')
    $.ui.log(`${label}: ${how}, sent as you typed it (it has images).`)

    return null
  }

  await record($, 'dropped')
  $.clock.after(300, () => {
    void backInBox($, draft)
  })

  return { drop: 'Not sent: your message goes back in the box.' }
}

// Auto mode's look at a prompt on its way in. A small fast model looks first,
// and most messages go straight on from there; only one it doubts gets the
// full check. Resolves the text to send in its place, null to send it as
// typed, or `{ drop }` when it is not sent (then it is put back in the box,
// unless it carries images, which text put back would lose).
export async function improveOnSubmit($: EngineInterface, draft: string, hasMedia: boolean) {
  const label = `Auto ${IMPROVE.label.toLowerCase()}`

  if (draft.length > AUTO_MAX_CHARS || draft.split('\n').length > AUTO_MAX_LINES) {
    $.ui.log(`${label}: a long message is left as typed.`)

    return null
  }

  const stop = startRun()

  if (!stop) {
    return null
  }

  try {
    return await autoCheck($, draft, hasMedia, stop, label)
  } finally {
    run.busy = false
  }
}

async function autoCheck(
  $: EngineInterface,
  draft: string,
  hasMedia: boolean,
  stop: AbortController,
  label: string,
): Promise<string | null | { drop: string }> {
  const isStrict = isStrictFrom(await readHistory($))
  await update($, status, () => working(CHECKING))
  const look = await gate($, draft, isStrict, stop)

  if (look === 'clear' || stop.signal.aborted) {
    // Said nowhere: a message that passes just goes, as if auto mode were off.
    await update($, status, () => IDLE)

    return null
  }

  const { texts: [safe = draft], kept } = protect([draft])
  const ask = `<draft>\n${safe}\n</draft>`
  let reply = await complete($, ask, 'auto', stop, isStrict)
  let hasAnswered = false

  if ('questions' in reply) {
    await update($, status, () => working(ASKING))
    const answers = await interview($, reply.questions, stop)

    // Dismissed: not sent, as with the dialog below.
    if (answers === null) {
      return notSent($, draft, hasMedia, label, 'questions dismissed')
    }

    await update($, status, () => working(IMPROVE.doing))
    reply = await complete($, withAnswers(ask, answers), 'plain', stop)
    hasAnswered = true
  }

  // Cancel after the questions were answered: the button said Cancel, not
  // "send as typed", so the message is not sent and goes back in the box.
  if (hasAnswered && 'why' in reply && reply.why === 'cancelled') {
    return notSent($, draft, hasMedia, label, 'cancelled')
  }

  if (!('prompt' in reply)) {
    await update($, status, () => IDLE)

    // Only a failure is said; a message found clear, or a check skipped, just goes.
    if (!('clear' in reply) && !('why' in reply && reply.why === 'cancelled')) {
      $.ui.toast(
        `${label}: the check failed (${'why' in reply ? reply.why : 'no rewrite came back'}), sent as you typed it.`,
      )
    }

    return null
  }

  // The proposal is reviewed in the dialog alone: the band shows it with no
  // buttons of its own, so it cannot be taken twice.
  await settle($, draft, reply, kept, true)
  const options = ['Send improved', 'Send original', 'Refine', ...(hasMedia ? [] : ['Edit mine'])]

  for (let round = 0; round < 6; round += 1) {
    const now = await read($, status)

    if (now.phase !== 'review') {
      break
    }

    let choice: string

    try {
      choice = await $.ui.ask(`${IMPROVE.done}:\n\n${asShown(now)}\n\nWhich one do you want to send?`, {
        header: IMPROVE.label,
        options,
      })
    } catch {
      return notSent($, draft, hasMedia, label, 'dismissed')
    }

    if (choice === 'Send improved') {
      await update($, status, () => IDLE)
      await record($, 'improved')
      $.ui.log(`${label}: sent the improved prompt.`)

      return now.proposal
    }

    if (choice === 'Send original') {
      await update($, status, () => IDLE)
      await record($, 'original')
      $.ui.log(`${label}: sent as you typed it.`)

      return null
    }

    if (choice === 'Edit mine') {
      return notSent($, draft, hasMedia, label, 'not sent')
    }

    await refine($, choice === 'Refine' ? undefined : choice, true)
  }

  await update($, status, () => IDLE)
  await record($, 'original')
  $.ui.log(`${label}: stopped after several rounds of Refine, sent as you typed it.`)

  return null
}

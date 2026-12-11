import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { Status } from '../types'
import { IMPROVE } from './improve'
import { rememberAnswers, rememberStyle, type Answer } from './memory'
import { complete, type Question, type Reply } from './model'
import { protect, restore, untagged, type Kept } from './protect'
import { ASKING, CHIP, IDLE, run } from './state'
import { DEFAULTS } from './settings'

const before = atom({ plugin: 'prompt-tools', key: 'before' } as const, null as string | null)
const pick = atom({ plugin: 'prompt-tools', key: 'pick' } as const, 0)
const settings = atom({ plugin: 'prompt-tools', key: 'settings' } as const, DEFAULTS, { shape: 'settings-3' })
const status = atom({ plugin: 'prompt-tools', key: 'status' } as const, IDLE, { shape: 'status-6' })

export const working = (note: string): Status => ({ phase: 'working', note })

// The engine's question dialog takes typing only while the prompt box is
// empty ("Send or clear your message to answer"), and Improve leaves the
// person's draft there. So while it asks, the draft steps out of the box, and
// comes back once they answered or dismissed it (below anything typed since).
// A draft holding an image or a paste stays put (text put back would drop
// it): the dialog's options are still there to pick, only typing waits.
function boxText($: EngineInterface) {
  return $.prompt
    .read()
    .then(r => r.text)
    .catch(() => '')
}

/**
 * Puts text the person typed back in the prompt box, so it is never lost:
 * below whatever they have typed there since, and nothing at all when the
 * box already holds it. A box that will not take text just now (another
 * dialog has the keys) is tried again for a few seconds; after that the text
 * goes into the chat to copy.
 */
export async function backInBox($: EngineInterface, text: string) {
  for (let tries = 0; tries < 6; tries += 1) {
    const box = await boxText($)

    if (box.trim() === text.trim()) {
      return
    }

    const { isFilled } = await $.prompt
      .fill(box.trim() ? { text: `\n\n${text}`, mode: 'append' } : { text })
      .catch(() => ({ isFilled: false }))

    if (isFilled) {
      return
    }

    await new Promise<void>(done => {
      $.clock.after(1000, () => done())
    })
  }

  // The error is a toast; the text itself goes into the chat, where it stays to copy.
  $.ui.toast('The prompt box would not take your text back: it is in the chat to copy.')
  $.ui.log(`Your text, to copy:\n\n${text}`)
}

async function askWithEmptyBox<T>($: EngineInterface, ask: () => Promise<T>): Promise<T> {
  const draft = await boxText($)
  const isCleared =
    draft && !CHIP.test(draft)
    ? await $.prompt
        .fill({ text: '' })
        .then(r => r.isFilled)
        .catch(() => false)
    : false

  try {
    return await ask()
  } finally {
    if (isCleared) {
      await backInBox($, draft)
    }
  }
}

// Asks the person each question in the engine's own dialog, and with
// Memory on keeps the answers for this project. Null: dismissed, or the
// run was cancelled meanwhile.
export async function interview($: EngineInterface, questions: Question[], stop: AbortController) {
  const answers = await askWithEmptyBox($, async () => {
    const given: Answer[] = []

    for (const q of questions) {
      try {
        const a = await $.ui.ask(q.question, { options: q.options, ...(q.header ? { header: q.header } : {}) })
        given.push({ q: q.question, a })
      } catch {
        return null
      }
    }

    return given
  })

  if (!answers || stop.signal.aborted) {
    return null
  }

  if ((await read($, settings)).memory) {
    await rememberAnswers($, answers).catch(() => undefined)
  }

  return answers
}

export const withAnswers = (ask: string, answers: Answer[]) =>
  `${ask}\n\n<answers>\n${answers.map(one => `Q: ${untagged(one.q)}\nA: ${untagged(one.a)}`).join('\n\n')}\n</answers>\n\nWork the answers into the rewrite as facts the person gave.`

// A proposal as a dialog shows it: the what-changed line first, when there is one.
export const asShown = (now: { proposal: string; changes?: string }) =>
  now.changes ? `What changed: ${now.changes}\n\n${now.proposal}` : now.proposal

// Leaves a reply up for review, with what was protected put back, or says
// why there is none.
export async function settle(
  $: EngineInterface,
  draft: string,
  reply: Reply,
  kept: Kept = [],
  inDialog = false,
  required: Kept = kept,
) {
  if ('clear' in reply) {
    await update($, status, () => IDLE)
    $.ui.toast('This prompt is already clear; it was left as typed.')

    return 'This prompt is already clear; it was left as typed.'
  }

  if ('prompt' in reply) {
    const { text: proposal, missing } = restore(reply.prompt, kept, required)
    const { changes } = reply

    if (missing.length > 0) {
      $.ui.toast(
        `${missing.length} image(s), paste(s), code, link(s) or @-mention(s) the rewrite left out ${missing.length === 1 ? 'was' : 'were'} added back at the end.`,
      )
    }

    await update($, pick, () => 0)
    await update($, status, (): Status => ({
      phase: 'review',
      draft,
      proposal,
      ...(changes ? { changes } : {}),
      ...(inDialog ? { inDialog } : {}),
    }))

    return `${IMPROVE.done} is above the prompt box: Accept, Refine or Discard.`
  }

  // A failure is a toast, and the band goes back to its toolbar.
  const why = 'why' in reply ? reply.why : 'no rewrite came back'
  await update($, status, () => IDLE)

  if (why === 'cancelled') {
    return 'Cancelled.'
  }

  $.ui.toast(`${IMPROVE.label} failed: ${why}.`)

  return `${IMPROVE.label} failed: ${why}.`
}

// A run that throws ends as a failure said in a toast, never as a band left on "working".
const broke = (error: unknown) =>
  `it stopped on an error${error instanceof Error && error.message ? ` (${error.message.slice(0, 120)})` : ''}`

// How long a run may hold `busy` before the band says "working": a run
// younger than this is still starting, not stuck.
const STARTING_MS = 5000

// One run at a time: `busy` is taken before any await, so a double press
// starts one run, and each run has its own Cancel.
export function startRun(): AbortController | undefined {
  if (run.busy) {
    return undefined
  }

  run.busy = true
  run.since = Date.now()
  run.stop = new AbortController()

  return run.stop
}

// Runs an action over `draft`, interviewing the person where the model asks
// to, and leaves the proposal up for review. Resolves what to tell them.
export async function propose($: EngineInterface, draft: string, inDialog = false) {
  // An empty box: a toast that goes by itself, not a note left in the band.
  if (!draft.trim()) {
    $.ui.toast(`Nothing to ${IMPROVE.label.toLowerCase()}: type a prompt first.`)

    return 'Type a prompt first.'
  }

  let stop = startRun()

  if (!stop && Date.now() - run.since > STARTING_MS) {
    // Busy, yet the band shows no run and no suggestion: a run that ended
    // without freeing itself. It is freed here, so Improve is never left dead.
    // Not a run that has only just started: its band is not up yet, and
    // freeing it (a double press, or a press as auto mode starts) would run two.
    const phase = (await read($, status)).phase

    if (run.busy && Date.now() - run.since > STARTING_MS && (phase === 'idle' || phase === 'done')) {
      run.busy = false
      stop = startRun()
    }
  }

  if (!stop) {
    $.ui.toast('Promptly is already working on a rewrite.')

    return 'Already working.'
  }

  try {
    await update($, status, () => working(IMPROVE.doing))
    const { texts: [safe = draft], kept } = protect([draft])
    const ask = `<draft>\n${safe}\n</draft>`
    let reply = await complete($, ask, 'ask', stop)

    if ('questions' in reply) {
      await update($, status, () => working(ASKING))
      const answers = await interview($, reply.questions, stop)

      if (answers === null) {
        await update($, status, () => IDLE)

        return 'Cancelled.'
      }

      await update($, status, () => working(IMPROVE.doing))
      reply = await complete($, withAnswers(ask, answers), 'plain', stop)
    }

    return await settle($, draft, reply, kept, inDialog)
  } catch (error) {
    return await settle($, draft, { why: broke(error) })
  } finally {
    run.busy = false
  }
}

// Refine's own options: only these are kept as a lasting wish (Memory on);
// words typed under Other are about this one rewrite.
const REFINE_OPTIONS = ['Shorter', 'More detail', 'Closer to my wording']

// What was asked to change, by the person's own word: Refine on a proposal.
// `isWithin`: it is part of a run in progress (auto mode's dialog), which
// stays the one run; each Refine still has a Cancel of its own, so
// cancelling one round leaves the next free to run.
export async function refine($: EngineInterface, given?: string, isWithin = false) {
  const now = await read($, status)
  if (now.phase !== 'review') {
    return
  }

  let wish = given?.trim() ?? ''

  try {
    wish ||= await askWithEmptyBox($, () =>
      $.ui.ask('What should change in the rewrite?', { header: 'Refine', options: REFINE_OPTIONS }),
    )
  } catch {
    return
  }

  if (REFINE_OPTIONS.includes(wish) && (await read($, settings)).memory) {
    await rememberStyle($, wish).catch(() => undefined)
  }

  // Accepted or discarded while the question was open: nothing left to refine.
  const still = await read($, status)

  if (still.phase !== 'review' || still.proposal !== now.proposal) {
    return
  }

  const stop = isWithin ? (run.stop = new AbortController()) : startRun()

  if (!stop) {
    return
  }

  try {
    await update($, status, () => working('Refining'))
    const {
      texts: [safeDraft = now.draft, safeProposal = now.proposal],
      kept,
    } = protect([now.draft, now.proposal])
    // Only what the person's own draft held must come back: what an earlier
    // rewrite added may be refined away.
    const fromDraft = kept.slice(0, protect([now.draft]).kept.length)
    const reply = await complete(
      $,
      `<draft>\n${safeDraft}\n</draft>\n\n<rewrite>\n${safeProposal}\n</rewrite>\n\n<feedback>\n${untagged(wish)}\n</feedback>\n\nRevise the rewrite as the feedback asks, still true to the draft.`,
      'plain',
      stop,
    )
    await settle($, now.draft, reply, kept, now.inDialog, fromDraft)

    // A refine that fails keeps the proposal it started from; settle said why.
    if ((await read($, status)).phase !== 'review') {
      await update($, status, () => now)
    }
  } catch (error) {
    // The proposal it started from stays up.
    await update($, status, () => now)
    $.ui.toast(`Refine: ${broke(error)}.`)
  } finally {
    if (!isWithin) {
      run.busy = false
    }
  }
}

// Accept puts the rewrite in the box. When the box no longer holds the draft
// that was improved (typed on while it ran), it asks first rather than
// overwrite that: replace it, add the rewrite below it, or leave it. A box
// holding an image or a paste is not replaced (that would drop them): the
// rewrite is armed instead, and Enter sends it in the draft's place.
export async function accept($: EngineInterface) {
  const now = await read($, status)

  if (now.phase !== 'review') {
    return
  }

  const box = await boxText($)
  let mode: 'replace' | 'append' = 'replace'

  if (box.trim() && box.trim() !== now.draft.trim()) {
    let choice: string

    try {
      choice = await askWithEmptyBox($, () =>
        $.ui.ask('The prompt box changed while Improve ran. What should Accept do with what is there now?', {
          header: 'Accept',
          options: ['Replace it with the rewrite', 'Add the rewrite below it', 'Keep what I typed'],
        }),
      )
    } catch {
      return
    }

    if (choice === 'Keep what I typed') {
      return
    }

    mode = choice === 'Add the rewrite below it' ? 'append' : 'replace'

    // Discarded, refined or sent while the question was open: nothing to accept.
    const still = await read($, status)

    if (still.phase !== 'review' || still.proposal !== now.proposal) {
      return
    }
  }

  if (mode === 'replace' && CHIP.test(box)) {
    await update($, status, (): Status => ({ phase: 'armed', draft: box, proposal: now.proposal }))
    $.ui.toast('Press Enter to send the rewrite in place of your draft; its images and pastes go with it.')

    return
  }

  const filled = await $.prompt
    .fill(mode === 'append' ? { text: `\n\n${now.proposal}`, mode: 'append' } : { text: now.proposal })
    .catch(() => ({ isFilled: false }))

  if (!filled.isFilled) {
    $.ui.toast('The prompt box would not take the rewrite just now; it is still here to Accept again.')

    return
  }

  await update($, before, () => box)
  await update($, status, (): Status => ({ phase: 'done' }))
}

export async function undo($: EngineInterface) {
  const draft = await read($, before)

  // The rewrite was added below a draft with an image or a paste: text put
  // back in its place would drop them.
  if (draft !== null && CHIP.test(await boxText($))) {
    $.ui.toast('Undo would drop the image or paste in the box, so it was left: delete the rewrite by hand.')
    await update($, before, () => null)
    await update($, status, () => IDLE)

    return
  }

  if (draft !== null) {
    const { isFilled } = await $.prompt.fill({ text: draft }).catch(() => ({ isFilled: false }))

    // Refused: the draft is kept, so Undo can be pressed again.
    if (!isFilled) {
      $.ui.toast('This app would not take text into the prompt box; Undo is still there.')

      return
    }
  }

  await update($, before, () => null)
  await update($, status, () => IDLE)
}

// Back from an armed rewrite to its review, nothing sent.
export async function disarm($: EngineInterface) {
  await update($, status, (s): Status =>
    s.phase === 'armed' ? { phase: 'review', draft: s.draft, proposal: s.proposal } : s,
  )
}

// The review as tappable choices in the engine's own question dialog: the
// road for a surface that draws no band (a phone), after a typed command.
// A prompt a plugin sends has no @-mention or image expanded: such a
// rewrite goes through the box (Edit first) instead.
const MENTION = /(?<![\w.@])@[\w~]/

export async function reviewByDialog($: EngineInterface) {
  for (let round = 0; round < 6; round += 1) {
    const now = await read($, status)

    if (now.phase !== 'review') {
      return 'Cancelled.'
    }

    const canSend = !MENTION.test(now.proposal) && !CHIP.test(now.proposal)
    let choice: string

    try {
      choice = await $.ui.ask(
        `${IMPROVE.done}:\n\n${asShown(now)}\n\n${canSend ? 'What next?' : 'What next? (It names files or attachments, so it goes through the prompt box to send.)'}`,
        {
          header: IMPROVE.label,
          options: canSend ? ['Send it', 'Edit first', 'Refine', 'Discard'] : ['Edit first', 'Refine', 'Discard'],
        },
      )
    } catch {
      await update($, status, () => IDLE)

      return `${IMPROVE.done}:\n\n${now.proposal}`
    }

    if (choice === 'Send it') {
      await update($, status, () => IDLE)

      // Sent while this command still runs, on the person's own choice just
      // made: that is what makes the turn theirs. It is queued, and starts
      // once the command has returned.
      try {
        await $.prompt.submit({ text: now.proposal, asUser: true, consent: 'Chose "Send it" for the rewrite' })
      } catch (error) {
        return `The rewrite could not be sent${error instanceof Error && error.message ? ` (${error.message.slice(0, 120)})` : ''}. Copy it from here:\n\n${now.proposal}`
      }

      return `${IMPROVE.done}, sent:\n\n${now.proposal}`
    }

    if (choice === 'Edit first') {
      // A box holding an image or a paste keeps it: the rewrite goes below.
      const box = await boxText($)
      const filled = await $.prompt
        .fill(CHIP.test(box) ? { text: `\n\n${now.proposal}`, mode: 'append' } : { text: now.proposal })
        .catch(() => ({ isFilled: false }))
      await update($, before, () => (filled.isFilled ? box : null))
      await update($, status, (): Status => (filled.isFilled ? { phase: 'done' } : IDLE))

      return filled.isFilled
        ? `${IMPROVE.done} is in the prompt box to edit and send.`
        : `This app would not take text into the prompt box. Copy it from here:\n\n${now.proposal}`
    }

    if (choice === 'Discard') {
      await update($, status, () => IDLE)

      return 'Discarded.'
    }

    // Refine, or words of their own typed under Other: those are the feedback.
    await refine($, choice === 'Refine' ? undefined : choice)
  }

  const last = await read($, status)
  await update($, status, () => IDLE)

  return last.phase === 'review' ? `Stopped after several rounds. The last rewrite:\n\n${last.proposal}` : 'Stopped after several rounds.'
}

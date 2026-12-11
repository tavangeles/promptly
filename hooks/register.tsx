import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Status } from '../types'
import { improveOnSubmit } from './auto'
import { propose, reviewByDialog } from './flow'
import { IMPROVE } from './improve'
import { forget, listMemory, readMemory } from './memory'
import { SETTINGS, normalise, textOf, DEFAULTS } from './settings'
import { swapIn } from './protect'
import { IDLE, PANE, SETTINGS_KEY, run } from './state'
import { draw, keyAt } from './ui'

const auto = atom({ plugin: 'prompt-tools', key: 'auto' } as const, false)
const before = atom({ plugin: 'prompt-tools', key: 'before' } as const, null as string | null)
const hidden = atom({ plugin: 'prompt-tools', key: 'hidden' } as const, false)
const settings = atom({ plugin: 'prompt-tools', key: 'settings' } as const, DEFAULTS, { shape: 'settings-3' })
const started = atom({ plugin: 'prompt-tools', key: 'started' } as const, false)
const status = atom({ plugin: 'prompt-tools', key: 'status' } as const, IDLE, { shape: 'status-6' })
const view = atom({ plugin: 'prompt-tools', key: 'view' } as const, 'tools' as 'tools' | 'settings')

// Promptly's wiring: its commands, auto mode on the way in, and where it is
// drawn. The work is in flow.ts, the model calls in model.ts, what the model
// is told in rules.ts, what is remembered in memory.ts, the drawing in ui.tsx.
const KEYS = ['up', 'down', 'left', 'right', 'escape', 'return']

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    // A reload mid-run leaves no run behind it, and the band opens on its toolbar.
    // So does a review whose dialog went with the reload.
    await update($, status, (s): Status => (s.phase === 'working' || (s.phase === 'review' && s.inDialog) ? IDLE : s))
    await update($, view, () => 'tools')
    const kept = normalise(await $.store.get(SETTINGS_KEY))
    await update($, settings, () => kept)

    // Once a session: a reload runs this again, and must not undo an
    // /improve off the person gave since.
    if (!(await read($, started))) {
      await update($, started, () => true)
      await update($, auto, () => kept.autoAtStart)
    }

    await $.command.register({ name: IMPROVE.id, description: `${IMPROVE.description} (/${IMPROVE.id} <draft>)` })

    await $.command.register({
      name: 'promptly',
      description: 'Show the Promptly toolbar again after its ✕ closed it (/promptly pane opens it beside the chat)',
    })

    return next(e)
  })

  on('command.run', { command: 'promptly' }, async ($, e) => {
    if (e.args.trim().toLowerCase() === 'pane') {
      const { isPlaced } = await $.ui.open({ id: PANE, title: 'Promptly' })

      return {
        text: isPlaced ? 'Promptly opened in a pane.' : 'This surface draws no pane: use /improve <draft> instead.',
        isTextDisplayOnly: true,
      }
    }

    const was = await read($, hidden)
    await update($, hidden, () => false)

    return {
      text: was ? 'Promptly is back above the prompt.' : 'Promptly is already showing above the prompt.',
      isTextDisplayOnly: true,
    }
  })

  // The typed road: `/improve <draft>` proposes over the draft given;
  // on, off, forget and nothing at all are its own words.
  on('command.run', { command: IMPROVE.id }, async ($, e) => {
    const draft = e.args.trim()
    const word = draft.toLowerCase()

    if (word === 'on' || word === 'off') {
      await update($, auto, () => word === 'on')

      return {
        text:
          word === 'on'
            ? `Auto ${IMPROVE.label.toLowerCase()} is on: just send your messages. A vague one comes back as a dialog to choose from; a clear one goes straight through. /${IMPROVE.id} off turns it off.`
            : `Auto ${IMPROVE.label.toLowerCase()} is off.`,
        isTextDisplayOnly: true,
      }
    }

    const forgetting = /^forget(?:\s+(\d+))?$/.exec(word)

    if (forgetting) {
      return {
        text: await forget($, forgetting[1] ? Number(forgetting[1]) : undefined),
        isTextDisplayOnly: true,
      }
    }

    if (!draft) {
      const isOn = await read($, auto)
      const s = await read($, settings)
      const remembered = listMemory(await readMemory($))

      return {
        text: [
          `Auto ${IMPROVE.label.toLowerCase()} is ${isOn ? 'ON: every message is checked before it goes' : 'OFF'}. /${IMPROVE.id} ${isOn ? 'off' : 'on'} turns it ${isOn ? 'off' : 'on'}.`,
          `/${IMPROVE.id} followed by a rough prompt rewrites just that one.`,
          `Settings (the ⚙ button changes them):\n${SETTINGS.map(def => `- ${def.label}: ${textOf(def, s)}`).join('\n')}`,
          remembered.length > 0
            ? `Remembered for this project (/${IMPROVE.id} forget <number> drops one, /${IMPROVE.id} forget drops all):\n${remembered.map((one, i) => `${i + 1}. ${one}`).join('\n')}`
            : s.memory
              ? 'Nothing remembered for this project yet: what you ask for in Refine, and your answers to questions, are kept for later rewrites here.'
              : 'Memory is off: Refine feedback and answers are not kept, and earlier chats are not read.',
        ].join('\n'),
        isTextDisplayOnly: true,
      }
    }

    // Reviewed in the dialog: the band shows the proposal without buttons.
    const said = await propose($, draft, true)

    // Nothing to review (already clear, cancelled, failed): say what happened.
    if ((await read($, status)).phase !== 'review') {
      return { text: said, isTextDisplayOnly: true }
    }

    return { text: await reviewByDialog($), isTextDisplayOnly: true }
  })

  // A message the person sends: after it there is nothing left to undo, and
  // the band goes back to its toolbar. An armed rewrite
  // goes in its draft's place; otherwise auto mode may look at it. Anything
  // else that comes in as a prompt (a task's notice, another session's
  // message, a plugin's prompt) passes untouched and settles nothing.
  on('prompt.submit', async ($, e, next) => {
    // Typed at the terminal, or sent from an app (which reaches a cloud
    // session as `sdk` or `bridge`).
    if (!['composer', 'sdk', 'bridge'].includes(e.origin.kind) || e.isMeta) {
      return next(e)
    }

    const was = await read($, status)
    await update($, before, () => null)
    // A slash command leaves an armed rewrite armed: it is for the draft still
    // in the box. A suggestion still up for review in the band goes with the
    // message it was for; one a dialog holds is that dialog's to settle.
    await update($, status, (s): Status =>
      s.phase === 'done' || ((s.phase === 'armed' || (s.phase === 'review' && !s.inDialog)) && !e.command) ? IDLE : s,
    )
    await update($, view, () => 'tools')

    if (was.phase === 'armed' && !e.command) {
      const swapped = swapIn(was.draft, was.proposal, e.text)

      if (swapped !== undefined) {
        return next({ ...e, text: swapped })
      }

      $.ui.toast('The rewrite could not be matched to what you sent, so your message went as typed.')

      return next(e)
    }

    // Three words or more; in a script written without spaces (Chinese,
    // Japanese, Korean), a handful of characters.
    const said = e.text.trim()
    const isLong = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(said) ? said.length >= 6 : said.split(/\s+/).length >= 3
    const isRequest = !e.command && !said.startsWith('/') && isLong

    // Auto mode needs someone to ask: a run with no surface (claude -p, the
    // SDK) has none, and its prompts go as they are.
    if (isRequest && (await read($, auto)) && (await $.session.surfaces()).length > 0) {
      let out: Awaited<ReturnType<typeof improveOnSubmit>>

      // A check that breaks sends the message as typed and frees the band,
      // never leaves it stuck mid-run.
      try {
        out = await improveOnSubmit($, e.text, (e.attachments?.length ?? 0) > 0)
      } catch (error) {
        await update($, status, () => IDLE)
        $.ui.toast(
          `Auto improve: the check failed${error instanceof Error && error.message ? ` (${error.message.slice(0, 120)})` : ''}, sent as you typed it.`,
        )
        out = null
      }

      if (out !== null && typeof out !== 'string') {
        return out
      }

      if (typeof out === 'string') {
        return next({ ...e, text: out })
      }
    }

    return next(e)
  })

  // Drawn in two places, so it shows wherever the surface has room for it:
  // the band above the prompt, and a pane beside the chat.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // Closed: nothing, unless a rewrite runs or waits for review.
    const phase = (await read($, status)).phase
    if ((await read($, hidden)) && phase !== 'working' && phase !== 'review' && phase !== 'armed') {
      return next(e)
    }

    run.band = e.requestId

    return draw($, $.ui.resolve(e), e.requestId, e.surface)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, ($, e) => draw($, $.ui.resolve(e), e.requestId, e.surface))

  // The keys a suggestion, an armed rewrite or open settings take (keyAt
  // says which, and when Claude keeps Esc); typing is never taken, and every
  // other key goes on as pressed.
  for (const component of ['Prompt', 'AbovePrompt', 'Pane'] as const) {
    on('ui.key', { component, key: KEYS }, async ($, e, next) => ((await keyAt($, e, component)) ? {} : next(e)))
  }
}

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { PromptSettings } from '../types'
import { marked, type Piece } from './diff'
import { accept, disarm, propose, refine, undo } from './flow'
import { IMPROVE } from './improve'
import { SETTINGS, cycle, textOf, DEFAULTS } from './settings'
import { ASKING, CHECKING, IDLE, PANE, SETTINGS_KEY, run } from './state'

const auto = atom({ plugin: 'prompt-tools', key: 'auto' } as const, false)
const hidden = atom({ plugin: 'prompt-tools', key: 'hidden' } as const, false)
const pick = atom({ plugin: 'prompt-tools', key: 'pick' } as const, 0)
const selected = atom({ plugin: 'prompt-tools', key: 'selected' } as const, 0)
const settings = atom({ plugin: 'prompt-tools', key: 'settings' } as const, DEFAULTS, { shape: 'settings-3' })
const status = atom({ plugin: 'prompt-tools', key: 'status' } as const, IDLE, { shape: 'status-6' })
const view = atom({ plugin: 'prompt-tools', key: 'view' } as const, 'tools' as 'tools' | 'settings')

type Kit = ReturnType<EngineInterface['ui']['resolve']>

// Done's place in the highlight's walk: after the last setting.
const DONE_AT = SETTINGS.length
const settingKey = (at: number) => (at === DONE_AT ? 'settings-done' : `setting-${SETTINGS[at]?.key}`)

// Between the toolbar and the settings. Opening them highlights the first
// setting; where the band holds the keyboard (after ctrl+x tab or a click) the
// engine's focus mark is put on the same row, and back on Improve after. A band
// not holding the keys refuses that move, which is fine: the arrow keys work
// from the prompt too (the ui.key hooks in register).
async function switchView($: EngineInterface, site: string, to: 'tools' | 'settings') {
  await update($, view, () => to)
  await update($, selected, () => 0)
  await $.ui.focus({ requestId: site, key: to === 'settings' ? settingKey(0) : IMPROVE.id }).catch(() => undefined)
}

// A settings change: shown at once, and kept for later sessions.
async function changeSetting($: EngineInterface, change: (s: PromptSettings) => PromptSettings) {
  const next = await update($, settings, change)
  await $.store.set(SETTINGS_KEY, next)
}

// An arrow key while the settings are open: up and down move the highlight
// through the settings and on to Done, left and right change the highlighted
// setting's value. Where the band holds the keys, its focus mark follows.
async function arrowInSettings($: EngineInterface, key: string, band: string | undefined) {
  const at = Math.min(Math.max(await read($, selected), 0), DONE_AT)
  const def = SETTINGS[at]

  if (key === 'up' || key === 'down') {
    const to = Math.min(Math.max(at + (key === 'down' ? 1 : -1), 0), DONE_AT)
    await update($, selected, () => to)

    if (band) {
      await $.ui.focus({ requestId: band, key: settingKey(to) }).catch(() => undefined)
    }

    return
  }

  if (def) {
    await changeSetting($, now => cycle(def, now, key === 'right' ? 1 : -1))
  }
}

// How long the Improve press waits for the prompt box's text.
const READ_MS = 3000

const SPARKED = `\u273B ${IMPROVE.button} \u273B`

// The suggestion's buttons, in order: the arrow keys walk them, Enter presses
// the highlighted one, Esc discards.
const REVIEW_KEYS = ['accept', 'refine', 'discard'] as const
const REVIEW_LABELS = ['Accept', 'Refine', 'Discard'] as const

async function reviewPress($: EngineInterface, i: number) {
  if (i === 0) {
    await accept($)
  } else if (i === 1) {
    // Not awaited: Refine asks and rewrites, longer than a key or press may take.
    void refine($)
  } else {
    await update($, status, () => IDLE)
  }
}

// A key hook has 50 ms; past this much of it, the key is left to go on.
const KEY_BUDGET_MS = 35

type KeyEvent = { key: string; ctrl?: true; meta?: true; shift?: true; requestId: string }
type Site = 'Prompt' | 'AbovePrompt' | 'Pane'

/**
 * True when Promptly takes the key, false to let it go on. A key hook has
 * 50 ms to answer, so this only decides, from a few quick reads, and the
 * work it starts runs after the answer.
 *
 * While Claude is working Esc is never taken: it stops Claude, as always.
 * From the prompt box, a key is taken only while the box is as Promptly
 * expects it, so typing there always wins. A decision that took too long to
 * be in time takes nothing, so no key ever acts twice.
 *
 * - A suggestion showing: ← → choose, Enter presses, Esc discards; from the
 *   prompt box only while it still holds the draft that was improved (once
 *   the person edits it, the keys are the box's again). A suggestion
 *   reviewed in a dialog takes no keys here.
 * - An armed rewrite: Esc takes it back to review.
 * - Open settings, while nothing else shows in the band: ↑ ↓ move, ← →
 *   change, Esc or Enter on Done close them; from the prompt box only while
 *   it is empty.
 */
export async function keyAt($: EngineInterface, e: KeyEvent, component: Site): Promise<boolean> {
  if (e.ctrl || e.meta || e.shift) {
    return false
  }

  // Nothing of Promptly's showing: the usual case, answered from two reads.
  const began = Date.now()
  const [now, shown] = await Promise.all([read($, status), read($, view)])

  if (now.phase !== 'review' && now.phase !== 'armed' && (now.phase === 'working' || shown !== 'settings')) {
    return false
  }

  const [at, info, box] = await Promise.all([
    read($, selected),
    $.session.info().catch(() => undefined),
    component === 'Prompt'
      ? $.prompt
          .read()
          .then(r => r.text.trim())
          .catch(() => '')
      : Promise.resolve(undefined),
  ])

  // Too slow to answer in time: the engine has let the key go on, or is
  // about to, so nothing is started here and the key acts once, as pressed.
  if (Date.now() - began > KEY_BUDGET_MS) {
    return false
  }

  // While Claude works (a turn, or an agent in the background), Esc is Claude's.
  if (e.key === 'escape' && info?.state?.status === 'busy') {
    return false
  }

  if (now.phase === 'review') {
    const isMine = box === undefined || box === now.draft.trim()

    return !now.inDialog && isMine && keyInReview($, e, component)
  }

  if (now.phase === 'armed') {
    if (e.key === 'escape') {
      void disarm($)

      return true
    }

    return false
  }

  // Esc always closes the settings; the other keys are the box's while it holds text.
  if ((box && e.key !== 'escape') || (e.key === 'return' && at !== DONE_AT)) {
    return false
  }

  const site = component === 'Pane' ? e.requestId : (run.band ?? e.requestId)

  void (e.key === 'escape' || e.key === 'return'
    ? switchView($, site, 'tools')
    : arrowInSettings($, e.key, component !== 'Prompt' ? e.requestId : undefined))

  return true
}

function keyInReview($: EngineInterface, e: KeyEvent, component: Site) {
  if (e.key === 'left' || e.key === 'right') {
    void (async () => {
      const at = Math.min(Math.max(await read($, pick), 0), REVIEW_KEYS.length - 1)
      const to = (at + (e.key === 'right' ? 1 : -1) + REVIEW_KEYS.length) % REVIEW_KEYS.length
      await update($, pick, () => to)

      if (component !== 'Prompt') {
        await $.ui.focus({ requestId: e.requestId, key: REVIEW_KEYS[to]! }).catch(() => undefined)
      }
    })()

    return true
  }

  // In the band or the pane, Enter is the focused button's own press.
  if (e.key === 'return' && component === 'Prompt') {
    void (async () => reviewPress($, Math.min(Math.max(await read($, pick), 0), REVIEW_KEYS.length - 1)))()

    return true
  }

  if (e.key === 'escape') {
    void reviewPress($, 2)

    return true
  }

  return false
}

// The ✕: the band goes until /promptly (or a new session). /improve and auto
// mode go on working; a rewrite in progress or to review still shows.
async function closeBand($: EngineInterface, site: string) {
  // In the pane, the ✕ closes the pane; the band is left as it is.
  if (site === PANE) {
    await $.ui.close({ id: PANE }).catch(() => undefined)

    return
  }

  await update($, hidden, () => true)
  $.ui.toast('Promptly closed. /promptly brings it back.')
}

// The proposal, with the words the rewrite added in the Claude accent and
// underlined (the underline carries it where colour does not).
// The marks for the proposal on show, kept: the band redraws often.
let marks: { draft: string; proposal: string; pieces: Piece[] | undefined } | undefined

const piecesOf = (draft: string, proposal: string) => {
  if (marks?.draft !== draft || marks.proposal !== proposal) {
    marks = { draft, proposal, pieces: marked(draft, proposal) }
  }

  return marks.pieces
}

const proposalText = (kit: Kit, proposal: string, pieces: Piece[] | undefined) => {
  const { Text } = kit

  if (!pieces) {
    return <Text>{proposal}</Text>
  }

  return (
    <Text>
      {pieces.map((piece, i) =>
        piece.isNew ? (
          <Text key={`piece-${i}`} color="claude" underline>
            {piece.text}
          </Text>
        ) : (
          piece.text
        ),
      )}
    </Text>
  )
}

// VS Code sizes a spacing step as the terminal does (`sm` is no row at all
// down) and draws every Button that is not dim as a filled one. So there the
// rows are `md` apart, and each view has one filled Button, the rest dim.
const isEditor = (surface: string) => surface === 'vscode' || surface === 'desktop'

// The desktop app gets the same views, on its own spacing scale: there `sm`
// is already a gap, the band keeps its `md` indent, and a Button is always
// the app's native one. Neither surface lets a Button take a colour: VS Code
// draws its own filled Button even for a `plain` one on a coloured Box.
const inCells = (surface: string) => surface === 'vscode'

// The band and the pane: a dim title line above whatever shows under it.
export async function draw($: EngineInterface, kit: Kit, site: string, surface: string) {
  const { Box, Text, Button } = kit
  const body = await drawBody($, kit, site, surface)
  // The settings show only while no run, suggestion or armed rewrite does.
  const phase = (await read($, status)).phase
  const inSettings =
    (await read($, view)) === 'settings' && phase !== 'working' && phase !== 'review' && phase !== 'armed'

  // VS Code: the band sits in the editor's own frame, so nothing is indented
  // again; the name in the Claude accent, and one button at the title's
  // right, named in a word (the editor draws a Button's label, not a glyph):
  // Done while settings are open, else a quiet Close.
  if (isEditor(surface)) {
    return (
      <Box flexDirection="column" rowGap={inCells(surface) ? 'md' : 'sm'}>
        <Box paddingX={inCells(surface) ? 0 : 'md'} justifyContent="space-between" alignItems="center" columnGap="lg">
          <Text>
            <Text color="claude" weight="semibold">
              Promptly
            </Text>
            <Text dimColor>{inSettings ? ' \u00B7 Settings: click one to change it' : ' \u00B7 Improve your prompt'}</Text>
          </Text>
          {inSettings ? (
            <Button key="settings-done" label="Done" variant="primary" onPress={() => switchView($, site, 'tools')} />
          ) : (
            <Button key="close" label="Close" dimColor onPress={() => closeBand($, site)} />
          )}
        </Box>
        {body}
      </Box>
    )
  }

  // rowGap: no row on the terminal (sm is 0 down there), a gap in the apps,
  // where the title otherwise sits on the buttons.
  return (
    <Box flexDirection="column" rowGap="sm">
      <Box paddingX="md" justifyContent="space-between" alignItems="center">
        <Text dimColor>Promptly - Improve your prompt</Text>
        {/* The ✕ at the title's right: while settings are open it closes
            them, as Done does; else it closes Promptly for the session. */}
        {inSettings ? (
          <Button key="settings-close" label="Close settings" dimColor onPress={() => switchView($, site, 'tools')}>
            {'✕'}
          </Button>
        ) : (
          <Button key="close" label="Close Promptly" dimColor onPress={() => closeBand($, site)}>
            {'✕'}
          </Button>
        )}
      </Box>
      {body}
    </Box>
  )
}

// The toolbar, its review card, its progress and its settings.
async function drawBody($: EngineInterface, kit: Kit, site: string, surface: string) {
  const { Box, Button, Progress, Text } = kit
  const now = await read($, status)
  const isAuto = await read($, auto)
  const shown = await read($, view)
  const s = await read($, settings)
  const editor = isEditor(surface)
  const cells = inCells(surface)
  const pad = cells ? 0 : 'md'
  const gap = cells ? 'md' : 'sm'

  // Spacing is in step names, which each surface sizes its own way: `sm`
  // inside a cluster, `lg` between clusters. Down, `sm` costs the terminal no
  // row. Every phase starts `md` in, where the prompt's text starts after its
  // `❯ ` on the terminal, so the band and the prompt line up. VS Code (see
  // isEditor) starts at its frame's edge, with `md` between rows.
  //
  // While it runs: the platform's own progress with no end known, a spinner
  // on the terminal, its label read out by a screen reader.
  if (now.phase === 'working') {
    return (
      <Box paddingLeft={pad} columnGap="lg" alignItems="center">
        <Progress label={now.note} />
        {now.note === ASKING ? (
          <Text dimColor>Answer in the dialog below</Text>
        ) : (
          <Button
            key="cancel"
            label={now.note === CHECKING ? 'Skip check (send as typed)' : 'Cancel'}
            dimColor={editor}
            onPress={() => run.stop.abort()}
          />
        )}
      </Box>
    )
  }

  // Before and after: the person's own draft stays in the box below, the
  // proposal stands here until they take it or drop it.
  if (now.phase === 'review') {
    // The arrow keys are the terminal's alone (the apps raise no ui.key):
    // there the highlight follows them, and the hint says the keys.
    const keys = surface === 'terminal'
    const chosen = await read($, pick)
    const pieces = piecesOf(now.draft, now.proposal)

    return (
      <Box paddingLeft={pad} flexDirection="column" rowGap={gap}>
        <Text dimColor>
          {IMPROVE.done} (your draft is unchanged below{pieces ? '; added words underlined' : ''})
        </Text>
        {now.changes && <Text dimColor>What changed: {now.changes}</Text>}
        <Box paddingLeft="md">{proposalText(kit, now.proposal, pieces)}</Box>
        {now.inDialog ? (
          <Text dimColor>Choose in the dialog below.</Text>
        ) : (
          <Box columnGap="sm" rowGap={gap} flexWrap="wrap" alignItems="center">
            {REVIEW_KEYS.map((key, i) => (
              <Button
                key={key}
                label={REVIEW_LABELS[i]}
                variant={i === (keys ? chosen : 0) ? 'primary' : undefined}
                dimColor={editor && i !== 0}
                autoFocus={i === 0 ? true : undefined}
                onPress={() => reviewPress($, i)}
              />
            ))}
            {keys && <Text dimColor>{'  \u2190\u2192 choose \u00B7 enter \u00B7 esc discards (until you edit the draft; esc is Claude\u2019s while it works)'}</Text>}
          </Box>
        )}
      </Box>
    )
  }

  // Accepted over a draft with an image or a paste: the draft stays in the
  // box with them, and Enter sends the rewrite in its place.
  if (now.phase === 'armed') {
    return (
      <Box paddingLeft={pad} flexDirection="column" rowGap={gap}>
        <Text dimColor>Enter sends this in place of your draft; its images and pastes go with it.</Text>
        <Box paddingLeft="md">
          <Text>{now.proposal}</Text>
        </Box>
        <Box columnGap="sm" rowGap={gap} flexWrap="wrap" alignItems="center">
          <Button key="disarm" label="Back" variant={editor ? 'primary' : undefined} onPress={() => disarm($)} />
          <Button key="discard" label="Discard" dimColor={editor} onPress={() => update($, status, () => IDLE)} />
          {surface === 'terminal' && <Text dimColor>{'  esc goes back'}</Text>}
        </Box>
      </Box>
    )
  }

  // The settings: a list, one button per setting with its value on it. The
  // arrow keys work wherever the keyboard is: up and down move the highlight
  // (❯ and the accent), left and right change its value. A press or click
  // moves a setting to its next value too. Esc or Done goes back. Every change is kept at once.
  if (shown === 'settings' && editor) {
    // VS Code: the settings side by side, wrapping, each a quiet button with
    // its value on it; Done and the hint are in the title row (draw).
    return (
      <Box paddingX={pad} columnGap="sm" rowGap={gap} flexWrap="wrap" alignItems="center">
        {SETTINGS.map((def, i) => (
          <Button
            key={settingKey(i)}
            label={`${def.label}: ${textOf(def, s)}`}
            dimColor
            onPress={() => changeSetting($, now => cycle(def, now))}
          />
        ))}
      </Box>
    )
  }

  if (shown === 'settings') {
    // The arrow keys and their highlight are the terminal's alone (the apps
    // raise no ui.key): there, the ❯ marks the highlighted setting and the
    // hint says the keys. The apps get their own buttons, a click each.
    const keys = surface === 'terminal'
    const at = keys ? await read($, selected) : -1
    const mark = (i: number) => (keys ? <Text color="claude">{i === at ? '❯' : ' '}</Text> : undefined)

    return (
      <Box paddingLeft="md" flexDirection="column" rowGap="sm">
        {SETTINGS.map((def, i) => (
          <Box key={def.key} columnGap="sm" alignItems="center">
            {mark(i)}
            <Button
              key={settingKey(i)}
              label={`${def.label}: ${textOf(def, s)}`}
              variant={i === at ? 'primary' : undefined}
              onPress={async () => {
                await update($, selected, () => i)
                await changeSetting($, now => cycle(def, now))
              }}
            />
          </Box>
        ))}
        <Box columnGap="sm" alignItems="center">
          {mark(DONE_AT)}
          <Button
            key="settings-done"
            label="Done"
            variant={at === DONE_AT ? 'primary' : undefined}
            onPress={() => switchView($, site, 'tools')}
          />
          <Text dimColor>
            {keys ? '  ↑↓ choose · ←→ change (prompt box empty) · enter on Done or esc to close' : 'Click a setting to change it'}
          </Text>
        </Box>
      </Box>
    )
  }

  // Nothing here is awaited by the press itself, so the button is never held
  // waiting: a prompt box that does not answer within a few seconds is said
  // in a toast, and the button can be pressed again.
  const improvePress = () => {
    void (async () => {
      const draft = await Promise.race([
        $.prompt
          .read()
          .then(r => r.text)
          .catch(() => undefined),
        new Promise<undefined>(done => {
          $.clock.after(READ_MS, () => done(undefined))
        }),
      ])

      if (draft === undefined) {
        $.ui.toast('The prompt box could not be read just now: try again.')

        return
      }

      await propose($, draft)
    })()
  }

  // Improve at the left, then Undo while there is one; Auto
  // and Settings at the right end, so they never move. The two sides wrap
  // apart onto two rows when the band is narrow. Improve is the main action:
  // drawn as primary, and where the focus starts, so ctrl+x tab then Enter
  // runs it. No letter shortcuts: a click, or the focus and Enter.
  return (
    <Box paddingX={pad} justifyContent="space-between" columnGap="lg" rowGap={gap} flexWrap="wrap" alignItems="center">
      <Box columnGap="sm" rowGap={gap} flexWrap="wrap" alignItems="center">
        <Button
          key={IMPROVE.id}
          label={editor ? SPARKED : IMPROVE.button}
          variant={surface !== 'terminal' ? 'primary' : undefined}
          autoFocus
          onPress={improvePress}
        >
          {/* On the terminal, its text between Claude's sparks, in the
              theme's Claude accent, not drawn as primary too, whose accent
              would tint its brackets another colour. The button's name is
              the text alone there. */}
          {surface === 'terminal' ? (
            <Text color="claude" bold>
              {SPARKED}
            </Text>
          ) : undefined}
        </Button>
        {now.phase === 'done' && <Button key="undo" label="Undo" dimColor onPress={() => undo($)} />}
      </Box>
      <Box columnGap="sm" alignItems="center">
        <Button
          key="auto"
          label={isAuto ? 'Auto: on' : 'Auto: off'}
          dimColor={!isAuto}
          onPress={() => update($, auto, on => !on)}
        />
        <Button key="settings" label="Settings" dimColor onPress={() => switchView($, site, 'settings')}>
          {/* On the terminal, a gear in its text form (U+FE0E asks the font
              for one column, not the wide emoji); the apps show the word. */}
          {surface === 'terminal' ? '⚙︎' : undefined}
        </Button>
      </Box>
    </Box>
  )
}

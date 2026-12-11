import type { Status } from '../types'

// What every part shares. The state atoms themselves are declared in each file
// that reads or writes them (the same plugin and key are the same value): the
// engine's scan reads an atom only where it is written in the file that uses it.
export const IDLE: Status = { phase: 'idle' }
export const SETTINGS_KEY = 'settings'
export const PANE = 'promptly'

// What the module itself holds: the run in progress (its Cancel, and `busy`,
// set before any await so a double press starts one run), and the band's id
// as its drawing last saw it (where the focus mark goes).
export const run: { stop: AbortController; busy: boolean; since: number; band: string | undefined } = {
  stop: new AbortController(),
  busy: false,
  since: 0,
  band: undefined,
}

// The status line shown while the person answers the model's questions:
// no Cancel then (the question dialog is theirs to dismiss).
export const ASKING = 'Waiting for your answers'

// Auto mode's check of a message on its way in: stopping it sends the
// message as typed, and its button says so.
export const CHECKING = 'Checking your prompt'

// An image or a paste in the prompt box is a chip the box holds beside its
// text; text put in the box in its place drops it. A draft holding one is
// never refilled: Accept arms the rewrite to be sent in its place instead.
// A chip's text carries its number ("[Image #1]", "[Pasted text #2 +40
// lines]"), which tells it from words the person typed in brackets.
export const CHIP = /\[(?:Image|Pasted text|Pasted|File|Document) #\d+[^\]\n]*\]/
export const PASTE = /\[(?:Pasted text|Pasted) #\d+[^\]\n]*\]/g

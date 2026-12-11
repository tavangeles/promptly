import { PASTE } from './state'

// What a rewrite must not touch: image and paste placeholders ([Image #1],
// [Pasted text #2 +40 lines]), fenced and inline code, links and @-mentions.
// Before the model sees a text each is swapped for a marker (⟦1⟧); after, the
// markers are put back exactly as typed. Every occurrence has its own marker,
// so a link given twice stays twice. One the rewrite dropped is added back at
// the end, and the caller tells the person. The tags Promptly itself wraps a
// draft in (<draft>, </draft> and the like) are swapped too, so a draft that
// holds one cannot close its own wrapper. So is a ⟦1⟧ the person typed
// themselves, which would otherwise be read as a marker on the way back.
const PROTECTED =
  /(`{3,})[\s\S]*?\1|<\/?(?:draft|rewrite|feedback|answers|message)>|`[^`\n]+`|\[(?:Image|Pasted text|Pasted|File|Document)\b[^\]\n]*\]|https?:\/\/(?:[^\s<>()[\]{}"']|\([^\s<>()]*\))+|(?<![\w.@])@[\w~][\w~./-]*|⟦\d+⟧/gi
const TRAILING = /[.,;:!?]+$/
const MARKER = /⟦(\d+)⟧/g

export type Kept = string[]

/** The texts with what must not change swapped for markers, one per occurrence. */
export function protect(texts: string[]): { texts: string[]; kept: Kept } {
  const kept: Kept = []
  const out = texts.map(text =>
    text.replace(PROTECTED, match => {
      // A link or mention ending a sentence keeps its full stop outside.
      const tail = /^[`[<⟦]/.test(match) ? '' : (TRAILING.exec(match)?.[0] ?? '')
      const item = tail ? match.slice(0, -tail.length) : match

      return `⟦${kept.push(item)}⟧${tail}`
    }),
  )

  return { texts: out, kept }
}

/**
 * The markers put back; `missing` lists what the rewrite dropped, added back
 * at the end. With several texts protected together (Refine: the draft and
 * the rewrite), an item counts as kept when its text is back, by any marker.
 * `required`: the items that must come back (the draft's own); the rest may go.
 */
export function restore(text: string, kept: Kept, required: Kept = kept): { text: string; missing: string[] } {
  const seen = new Set<number>()
  const back = text.replace(MARKER, (_marker, digits: string) => {
    const n = Number(digits)
    const item = kept[n - 1]

    // A marker the model made up, or repeated, is dropped.
    if (item === undefined || seen.has(n)) {
      return ''
    }

    seen.add(n)

    return item
  })
  const there = new Set([...seen].map(n => kept[n - 1]))
  const missing = [...new Set(required)].filter(item => !there.has(item))

  return {
    text: missing.length > 0 ? `${back.trimEnd()}\n\n${missing.join('\n')}` : back,
    missing,
  }
}

/**
 * Text the person gave that the model reads but does not hand back (an
 * answer, Refine feedback), with any of Promptly's own wrapper tags in it
 * defused, so it cannot close the block it sits in.
 */
export const untagged = (text: string) =>
  text.replace(/<(\/?)(draft|rewrite|feedback|answers|message)>/gi, '\u2039$1$2\u203A')

/** What the model is told about the markers. */
export const MARKER_RULE =
  'Markers such as ⟦1⟧ stand for images, pasted text, code, links and @-mentions the person included. Keep every marker exactly as written, each once, where it belongs in the rewrite.'

// An armed rewrite going out: see swapIn.
const IMAGE = /\[(?:Image|File|Document) #\d+[^\]\n]*\]/g
const literal = (text: string) =>
  text
    .replace(IMAGE, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s*')

/**
 * The armed rewrite as it goes in place of what was sent, its paste
 * placeholders swapped for the pasted text (a prompt on its way in has its
 * pastes expanded). Undefined when what was sent is no longer the armed
 * draft (edited since), or when two pastes sit side by side with nothing
 * between them to tell where one ends (or with words between them that a
 * paste holds too): then it is sent as typed.
 */
export function swapIn(draft: string, proposal: string, sent: string): string | undefined {
  const pastes = draft.match(PASTE) ?? []
  const parts = draft.split(PASTE)

  // Several large pastes: matching them back could take long, so it is not tried.
  if (pastes.length > 1 && sent.length > 100_000) {
    return undefined
  }

  if (parts.slice(1, -1).some(part => !literal(part))) {
    return undefined
  }
  const between = (capture: string) => new RegExp(`^\\s*${parts.map(literal).join(`\\s*(${capture})\\s*`)}\\s*$`)
  const plain = sent.replace(IMAGE, ' ')
  const found = between('[\\s\\S]*?').exec(plain)

  if (!found) {
    return undefined
  }

  // Several pastes: when the text between them also occurs inside one, where
  // one paste ends cannot be told. The shortest and the longest reading then
  // differ, and it is sent as typed.
  if (pastes.length > 1) {
    const longest = between('[\\s\\S]*').exec(plain)

    if (!longest || pastes.some((_, i) => (longest[i + 1] ?? '').trim() !== (found[i + 1] ?? '').trim())) {
      return undefined
    }
  }

  const pasted = new Map(pastes.map((one, i) => [one, found[i + 1] ?? '']))

  return proposal.replace(PASTE, one => pasted.get(one) ?? one)
}

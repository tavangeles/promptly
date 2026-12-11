// The words a rewrite added: the proposal cut into pieces, each marked new
// or kept from the draft, by the longest run of words the two share in order.
// Words are compared without case or punctuation. Undefined when marking
// would not help: nothing kept (all of it is new), or too long to compare.
export type Piece = { text: string; isNew: boolean }

const MAX_CELLS = 250_000

const bare = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

export const marked = (draft: string, proposal: string): Piece[] | undefined => {
  const tokens = proposal.split(/(\s+)/).filter(Boolean)
  const mine = tokens.map((t, i) => ({ t, i, word: bare(t) })).filter(one => !/^\s+$/.test(one.t))
  const theirs = draft.split(/\s+/).filter(Boolean).map(bare)
  const n = mine.length
  const m = theirs.length

  if (n === 0 || m === 0 || n * m > MAX_CELLS) {
    return undefined
  }

  // Longest common run, filled from the end.
  const table = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1))

  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      table[i]![j] =
        mine[i]!.word && mine[i]!.word === theirs[j]
          ? table[i + 1]![j + 1]! + 1
          : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
    }
  }

  const kept = new Set<number>()

  for (let i = 0, j = 0; i < n && j < m; ) {
    if (mine[i]!.word && mine[i]!.word === theirs[j]) {
      kept.add(mine[i]!.i)
      i += 1
      j += 1
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) {
      i += 1
    } else {
      j += 1
    }
  }

  if (kept.size === 0) {
    return undefined
  }

  // Space takes the mark of the words on both sides: new only between two new words.
  const isNew = (i: number): boolean => {
    if (!/^\s+$/.test(tokens[i]!)) {
      return !kept.has(i) && bare(tokens[i]!) !== ''
    }

    return i > 0 && i < tokens.length - 1 && isNew(i - 1) && isNew(i + 1)
  }

  const pieces: Piece[] = []

  tokens.forEach((text, i) => {
    const flag = isNew(i)
    const last = pieces.at(-1)

    if (last && last.isNew === flag) {
      last.text += text
    } else {
      pieces.push({ text, isNew: flag })
    }
  })

  return pieces
}

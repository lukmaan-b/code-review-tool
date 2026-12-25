import type { Hunk } from '../core/contracts.ts'

export const RowKind = { same: 0, removed: 1, added: 2, changed: 3, gap: 4 } as const

/** What each row shows. `before` and `after` are zero-based lines, or -1 for nothing. */
export interface Rows {
  length: number
  kind: Uint8Array
  before: Int32Array
  after: Int32Array
  /** For a gap, how many unchanged lines it hides. */
  hidden: Int32Array
}

const CONTEXT = 3
/** Hiding fewer lines than this wouldn't save space worth a click. */
const SMALLEST_GAP = 4

class Builder {
  kind: number[] = []
  before: number[] = []
  after: number[] = []
  hidden: number[] = []
  add(kind: number, before: number, after: number, hidden = 0) {
    this.kind.push(kind)
    this.before.push(before)
    this.after.push(after)
    this.hidden.push(hidden)
  }
  done(): Rows {
    return {
      length: this.kind.length,
      kind: Uint8Array.from(this.kind),
      before: Int32Array.from(this.before),
      after: Int32Array.from(this.after),
      hidden: Int32Array.from(this.hidden),
    }
  }
}

/** The first and last row of each run of changed rows. There is one run per hunk, however the diff is laid out. */
export function changeRuns({ kind, length }: Rows): [first: number, last: number][] {
  const runs: [number, number][] = []
  for (let i = 0; i < length; i++) {
    if (kind[i] === RowKind.same || kind[i] === RowKind.gap) continue
    const first = i
    while (i + 1 < length && kind[i + 1] !== RowKind.same && kind[i + 1] !== RowKind.gap) i++
    runs.push([first, i])
  }
  return runs
}

export function plainRows(lines: number): Rows {
  const after = Int32Array.from({ length: lines }, (_, i) => i)
  return { length: lines, kind: new Uint8Array(lines), before: new Int32Array(lines).fill(-1), after, hidden: new Int32Array(lines) }
}

/**
 * Lays out a diff. `split` puts removed and added lines beside each other.
 * Unchanged stretches are hidden unless `open` has their first new line, or `keep` says a line inside must show.
 */
export function diffRows(
  hunks: Hunk[],
  before: number,
  after: number,
  split: boolean,
  open: ReadonlySet<number>,
  keep: (after: number, before: number) => boolean = () => false,
): Rows {
  const rows = new Builder()
  let a = 0
  let b = 0
  const same = (length: number, first: boolean, last: boolean) => {
    const from = first ? 0 : Math.min(CONTEXT, length)
    const to = last ? length : Math.max(from, length - CONTEXT)
    let hide = to - from >= SMALLEST_GAP && !open.has(b + from)
    for (let i = from; hide && i < to; i++) if (keep(b + i, a + i)) hide = false
    for (let i = 0; i < length; i++) {
      if (hide && i === from) {
        rows.add(RowKind.gap, a + i, b + i, to - from)
        i = to - 1
      } else rows.add(RowKind.same, a + i, b + i)
    }
    a += length
    b += length
  }
  hunks.forEach(([oldStart, oldLength, newStart, newLength], n) => {
    same(oldStart - a, n === 0, false)
    if (split) {
      for (let i = 0; i < Math.max(oldLength, newLength); i++)
        rows.add(RowKind.changed, i < oldLength ? oldStart + i : -1, i < newLength ? newStart + i : -1)
    } else {
      for (let i = 0; i < oldLength; i++) rows.add(RowKind.removed, oldStart + i, -1)
      for (let i = 0; i < newLength; i++) rows.add(RowKind.added, -1, newStart + i)
    }
    a = oldStart + oldLength
    b = newStart + newLength
  })
  same(Math.min(before - a, after - b), !hunks.length, true)
  return rows.done()
}

import type { Commit } from '../core/contracts.ts'

/** How to draw one commit's part of the Git tree. Lanes count from the left. */
export interface LaneRow {
  lane: number
  /** Lines from the top of the row to its middle. */
  above: [from: number, to: number][]
  /** Lines from the middle of the row to its bottom. */
  below: [from: number, to: number][]
}

export function lanes(commits: Commit[]): LaneRow[] {
  /** The commit each lane is waiting for. */
  let waiting: (string | null)[] = []
  return commits.map(({ id, parents }) => {
    let lane = waiting.indexOf(id)
    const isNew = lane < 0
    if (isNew) {
      lane = waiting.indexOf(null)
      if (lane < 0) lane = waiting.length
    }
    const above = waiting.flatMap((w, i): [number, number][] => (w === null ? [] : [[i, w === id ? lane : i]]))
    const next = waiting.map(w => (w === id ? null : w))
    next[lane] = null
    const below: [number, number][] = next.flatMap((w, i) => (w == null ? [] : [[i, i] as [number, number]]))
    parents.forEach((parent, i) => {
      // The first parent continues straight down; branches join when their shared commit is reached.
      let to = i === 0 ? lane : next.indexOf(parent)
      if (to < 0) to = next.indexOf(null)
      if (to < 0) to = next.length
      next[to] = parent
      below.push([lane, to])
    })
    while (next.length && next.at(-1) == null) next.pop()
    waiting = Array.from(next, w => w ?? null)
    return { lane, above, below }
  })
}

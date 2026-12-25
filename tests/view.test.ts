import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lanes } from '../src/git/lanes.ts'
import type { Hunk } from '../src/core/contracts.ts'
import { changeRuns, diffRows, plainRows, RowKind, type Rows } from '../src/view/rows.ts'
import { glide } from '../src/view/glide.ts'

const list = (r: Rows) => Array.from({ length: r.length }, (_, i) => [r.kind[i], r.before[i], r.after[i], r.hidden[i]].join(' '))
const { same, removed, added, changed, gap } = RowKind

test('one column shows removed lines, then added ones', () => {
  const rows = diffRows([[1, 1, 1, 2]], 3, 4, false, new Set())
  assert.deepEqual(list(rows), [`${same} 0 0 0`, `${removed} 1 -1 0`, `${added} -1 1 0`, `${added} -1 2 0`, `${same} 2 3 0`])
})

test('side by side pairs them', () => {
  const rows = diffRows([[1, 1, 1, 2]], 3, 4, true, new Set())
  assert.deepEqual(list(rows), [`${same} 0 0 0`, `${changed} 1 1 0`, `${changed} -1 2 0`, `${same} 2 3 0`])
})

test('long unchanged stretches fold, and open again', () => {
  const hunk: [number, number, number, number] = [50, 1, 50, 1]
  const folded = diffRows([hunk], 100, 100, false, new Set())
  assert.deepEqual(list(folded).filter(r => r[0] === String(gap)), [`${gap} 0 0 47`, `${gap} 54 54 46`])
  assert.equal(folded.length, 1 + 3 + 2 + 3 + 1)
  assert.equal(diffRows([hunk], 100, 100, false, new Set([0, 54])).length, 101)
  assert.equal(diffRows([hunk], 100, 100, false, new Set(), n => n === 10).length, 47 + 3 + 2 + 3 + 1)
})

test('a branch and its merge draw as two lanes', () => {
  const c = (id: string, ...parents: string[]) => ({ id, parents, time: 0, author: '', subject: '' })
  const rows = lanes([c('merge', 'main', 'side'), c('side', 'base'), c('main', 'base'), c('base')])
  assert.deepEqual(rows.map(r => r.lane), [0, 1, 0, 0])
  assert.deepEqual(rows[0].below, [[0, 0], [0, 1]])
  assert.deepEqual(rows[3].above, [[0, 0], [1, 0]])
  assert.deepEqual(rows[3].below, [])
})

test('each hunk is one change to step through, in either layout', () => {
  const hunks: Hunk[] = [[2, 1, 2, 2], [20, 3, 21, 0], [40, 1, 38, 1]]
  for (const split of [true, false]) assert.equal(changeRuns(diffRows(hunks, 50, 48, split, new Set())).length, 3)
  assert.deepEqual(changeRuns(plainRows(5)), [])
})

test('a line that must show stays visible, by its old or new number', () => {
  const hunks: Hunk[] = [[2, 1, 2, 2]]
  const gaps = (keep?: (a: number, b: number) => boolean) => diffRows(hunks, 50, 51, false, new Set(), keep).kind.filter(k => k === RowKind.gap).length
  assert.equal(gaps(), 1)
  assert.equal(gaps(a => a === 31), 0)
  assert.equal(gaps((_, b) => b === 30), 0)
})

test('a glide arrives exactly, in the same time at any frame rate', () => {
  const run = (frame: number, goal: number) => {
    let at = 0
    let time = 0
    while (at !== goal) {
      const next = glide(at, goal, frame)
      assert.ok(Math.abs(goal - next) < Math.abs(goal - at))
      at = next
      time += frame
      assert.ok(time < 1000)
    }
    return time
  }
  for (const goal of [1, 700, -2500]) assert.ok(Math.abs(run(1000 / 144, goal) - run(1000 / 60, goal)) < 20)
  assert.ok(run(1000 / 60, 700) < 450)
})

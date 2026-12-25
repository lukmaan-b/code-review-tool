import type { Tokens, Version } from '../core/contracts.ts'

/** One side's text, ready to draw. */
export class Doc {
  readonly path: string
  readonly version: Version
  readonly text: string
  readonly lines: string[]
  readonly starts: Uint32Array
  /** Columns in the longest line, with tabs counted at full width. */
  readonly columns: number
  tokens: Tokens | null = null

  constructor(path: string, version: Version, text: string) {
    this.path = path
    this.version = version
    this.text = text
    this.lines = text.split('\n')
    if (this.lines.length > 1 && this.lines.at(-1) === '') this.lines.pop()
    this.starts = new Uint32Array(this.lines.length)
    let at = 0
    let columns = 0
    this.lines.forEach((line, i) => {
      this.starts[i] = at
      at += line.length + 1
      let width = line.length
      for (let t = line.indexOf('\t'); t >= 0; t = line.indexOf('\t', t + 1)) width += 3
      if (width > columns) columns = width
    })
    this.columns = columns
  }

  lineAt(offset: number) {
    let lo = 0
    let hi = this.starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo
  }

  /** The name at a column, unless it is inside a comment, string or keyword. */
  nameAt(line: number, column: number) {
    const text = this.lines[line]
    for (const m of text.matchAll(/[\p{ID_Start}$_][\p{ID_Continue}$]*/gu)) {
      if (m.index > column) return null
      const end = m.index + m[0].length
      if (column > end || (column === end && !/\W|$/.test(text[end] ?? ''))) continue
      return this.#styled(line, m.index) ? null : { start: m.index, end, name: m[0] }
    }
    return null
  }

  #styled(line: number, column: number) {
    if (!this.tokens) return false
    const { data, index } = this.tokens
    for (let i = index[line]; i < index[line + 1]; i += 3)
      if (data[i] <= column && column < data[i + 1]) return data[i + 2] !== 3 && data[i + 2] !== 5
    return false
  }
}

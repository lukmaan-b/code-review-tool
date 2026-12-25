import * as stylex from '@stylexjs/stylex'
import { color, font } from '../ui/tokens.stylex.ts'
import { lessMotion } from '../ui/motion.ts'
import type { Doc } from './doc.ts'
import { glide } from './glide.ts'
import { changeRuns, RowKind, type Rows } from './rows.ts'

const ROW = 22
const OVERSCAN = 12
/** Longer lines are cut, because laying out one huge line would stall the page. */
const MAX_COLUMNS = 2000

export type Side = 'before' | 'after'
export interface Spot {
  doc: Doc
  side: Side
  line: number
  start: number
  end: number
  name: string
  rect: DOMRect
}
export interface Content {
  before: Doc | null
  after: Doc | null
  rows: Rows
  split: boolean
  /** Shows + and - beside changed lines. */
  signs: boolean
}
/** Something of any height shown under a row, such as a comment. */
export interface Block {
  key: string
  row: number
  element: HTMLElement
}
export interface CodeViewEvents {
  canLink(doc: Doc): boolean
  open(spot: Spot): void
  hover(spot: Spot | null): void
  line(doc: Doc, side: Side, line: number): void
  gap(firstAfterLine: number): void
  scroll?(): void
}

/**
 * Draws code. Only the rows near the screen exist, and scrolling moves rows that left one end to the other,
 * so the cost doesn't depend on the length of the file.
 */
export class CodeView {
  #scroller = element('div', s.scroller)
  #canvas = element('div', s.canvas)
  #bar = element('div', s.bar)
  #barFill = element('div', s.barFill)
  #events: CodeViewEvents
  #content: Content | null = null
  #rows: Row[] = []
  #first = 0
  #blocks: (Block & { height: number })[] = []
  #sizes: ResizeObserver
  #resize: ResizeObserver
  #charWidth = 7.2
  #height = 0
  #spot: Spot | null = null
  #hoverTimer = 0
  #flash = -1
  #changes: [first: number, last: number][] = []
  #change = -1
  /** Where a smooth scroll is heading, while there is one. */
  #goal: number | null = null
  #frame = 0

  constructor(host: HTMLElement, events: CodeViewEvents) {
    this.#events = events
    this.#scroller.tabIndex = 0
    this.#scroller.role = 'group'
    this.#scroller.ariaLabel = 'Code'
    this.#scroller.append(this.#canvas)
    this.#bar.append(this.#barFill)
    host.append(this.#scroller, this.#bar)

    const probe = element('span', s.probe)
    probe.textContent = '0'.repeat(100)
    this.#canvas.append(probe)
    this.#charWidth = probe.getBoundingClientRect().width / 100 || 7.2
    probe.remove()

    this.#scroller.addEventListener('scroll', () => {
      this.#draw()
      this.#setSpot(null)
      this.#events.scroll?.()
    }, { passive: true })
    this.#bar.addEventListener('scroll', () => this.#canvas.style.setProperty('--x', `${-this.#bar.scrollLeft}px`))
    this.#scroller.addEventListener('pointerdown', () => this.#stopGlide(), { passive: true })
    this.#scroller.addEventListener('wheel', e => {
      this.#stopGlide()
      const x = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX
      if (this.#content?.split && x) this.#bar.scrollLeft += x
    }, { passive: true })
    this.#canvas.addEventListener('mousemove', e => this.#move(e))
    this.#canvas.addEventListener('mouseleave', () => this.#setSpot(null))
    this.#canvas.addEventListener('click', e => this.#click(e))

    this.#resize = new ResizeObserver(() => {
      this.#height = this.#scroller.clientHeight
      this.#draw()
    })
    this.#resize.observe(this.#scroller)
    this.#sizes = new ResizeObserver(entries => {
      for (const { target } of entries) {
        const block = this.#blocks.find(b => b.element === target)
        if (block) block.height = (target as HTMLElement).offsetHeight
      }
      this.#layout()
    })
  }

  get scrollTop() {
    return this.#scroller.scrollTop
  }
  set scrollTop(y: number) {
    this.#stopGlide()
    this.#scroller.scrollTop = y
    this.#draw()
  }

  /** Scrolls smoothly. A new goal takes over from wherever the last one had got to. */
  #glideTo(y: number, from = this.#scroller.scrollTop) {
    const limit = Math.max(0, this.#scroller.scrollHeight - this.#height)
    const goal = Math.max(0, Math.min(y, limit))
    if (lessMotion() || document.hidden) return void (this.scrollTop = goal)
    this.#stopGlide()
    // Across a long file, only the last few screens are worth watching.
    const reach = this.#height * 3
    let at = Math.max(goal - reach, Math.min(from, goal + reach, limit))
    this.#scroller.scrollTop = at
    this.#goal = goal
    let last = performance.now()
    let placed = this.#scroller.scrollTop
    const move = (now: number) => {
      // Someone moved the scrollbar or used the keyboard, so leave it to them.
      if (Math.abs(this.#scroller.scrollTop - placed) > 2) return void (this.#goal = null)
      at = glide(at, goal, Math.max(0, now - last))
      last = now
      this.#scroller.scrollTop = at
      placed = this.#scroller.scrollTop
      this.#draw()
      if (at === goal) this.#goal = null
      else this.#frame = requestAnimationFrame(move)
    }
    this.#frame = requestAnimationFrame(move)
  }

  #stopGlide() {
    cancelAnimationFrame(this.#frame)
    this.#goal = null
  }

  /** Eases in a file that replaced another, so the swap is noticed. */
  arrive() {
    if (!lessMotion()) this.#scroller.animate({ opacity: [0.2, 1] }, { duration: 140, easing: 'ease-out' })
  }

  show(content: Content) {
    this.#content = content
    this.#spot = null
    this.#flash = -1
    this.#changes = changeRuns(content.rows)
    this.#change = -1
    const digits = String(Math.max(content.before?.lines.length ?? 0, content.after?.lines.length ?? 0)).length
    const gutter = Math.ceil((Math.max(digits, 2) + 3) * this.#charWidth) + 12
    this.#canvas.style.setProperty('--gutter', `${gutter}px`)
    const columns = Math.min(MAX_COLUMNS, Math.max(content.before?.columns ?? 0, content.after?.columns ?? 0))
    const width = gutter + (columns + 4) * this.#charWidth
    set(this.#scroller, s.scroller, content.split && s.scrollerSplit)
    this.#canvas.style.width = content.split ? '100%' : `max(100%, ${width}px)`
    this.#bar.hidden = !content.split
    this.#barFill.style.width = content.split ? `calc(50% + ${width}px)` : '0'
    for (const row of this.#rows) row.element.remove()
    this.#rows = []
    this.#layout()
  }

  /** Colours arrive after the text, so the text never waits for them. */
  repaint() {
    this.#rows.forEach((row, i) => this.#fill(row, this.#first + i))
  }

  setBlocks(blocks: Block[]) {
    const old = new Map(this.#blocks.map(b => [b.key, b]))
    this.#blocks = blocks
      .filter(b => b.row >= 0)
      .sort((a, b) => a.row - b.row)
      .map(b => {
        const kept = old.get(b.key)
        old.delete(b.key)
        if (kept) return { ...b, height: kept.height }
        set(b.element, s.block)
        this.#canvas.append(b.element)
        this.#sizes.observe(b.element)
        return { ...b, height: b.element.offsetHeight }
      })
    for (const b of old.values()) {
      this.#sizes.unobserve(b.element)
      b.element.remove()
    }
    this.#layout()
  }

  rowOf(side: Side, line: number) {
    const lines = this.#content?.rows[side]
    return lines ? lines.indexOf(line) : -1
  }

  /** Brings a line a third of the way down the screen and marks it briefly. */
  reveal(side: Side, line: number, smooth = false) {
    const row = this.rowOf(side, line)
    if (row < 0) return
    this.#flash = row
    const y = Math.max(0, this.#top(row) - this.#height / 3)
    if (smooth) this.#glideTo(y)
    else this.scrollTop = y
    this.repaint()
  }

  /** Marks a change as the current one, without moving to it. */
  markChange(change: number) {
    this.#change = change
    this.repaint()
  }

  /**
   * Moves to the change after or before `from`, which can be -1 for none or Infinity for past the last.
   * A change too tall for the screen is paged through first. Returns the change now current, or null when there are no more.
   * `entering` says the file has just opened, so it moves in from the side the reader came from.
   */
  step(direction: 1 | -1, from: number, entering = false): number | null {
    // Quick presses count from where the last one is heading.
    const top = this.#goal ?? this.scrollTop
    const bottom = top + this.#height
    const edges = ([first, last]: [number, number]) => [this.#top(first), this.#top(last + 1)]
    let next = from === Infinity ? this.#changes.length - 1 : -1
    const now = this.#changes[from]
    if (now) {
      const [start, end] = edges(now)
      if (start < bottom && end > top) {
        const page = this.#height * 0.8
        const limit = this.#scroller.scrollHeight - this.#height
        if (direction > 0 && end > bottom + ROW && top < limit - 1) {
          this.#glideTo(top + page)
          return from
        }
        if (direction < 0 && start < top) {
          this.#glideTo(Math.max(top - page, start - ROW * 3))
          return from
        }
        next = from + direction
      } else next = this.#nearest(direction, top, bottom)
    } else if (from !== Infinity) next = this.#nearest(direction, top, bottom)

    const change = this.#changes[next]
    if (!change) return null
    const [start, end] = edges(change)
    const space = Math.max(ROW * 3, Math.min(this.#height / 3, this.#height - (end - start) - ROW * 3))
    const y = Math.max(0, start - space)
    this.#glideTo(y, entering ? Math.max(0, y - (direction * this.#height) / 3) : undefined)
    this.markChange(next)
    return next
  }

  /** The change to go to when the current one was scrolled away from. */
  #nearest(direction: 1 | -1, top: number, bottom: number) {
    if (direction > 0) {
      const at = this.#changes.findIndex(([first]) => this.#top(first) >= top)
      return at < 0 ? this.#changes.length : at
    }
    return this.#changes.findLastIndex(([, last]) => this.#top(last + 1) <= bottom)
  }

  destroy() {
    clearTimeout(this.#hoverTimer)
    this.#stopGlide()
    this.#resize.disconnect()
    this.#sizes.disconnect()
    this.#scroller.remove()
    this.#bar.remove()
  }

  #top(row: number) {
    let y = row * ROW
    for (const b of this.#blocks) {
      if (b.row >= row) break
      y += b.height
    }
    return y
  }

  #rowAt(y: number) {
    for (const b of this.#blocks) {
      if ((b.row + 1) * ROW > y) break
      y = Math.max((b.row + 1) * ROW, y - b.height)
    }
    return Math.floor(y / ROW)
  }

  #layout() {
    const total = this.#content?.rows.length ?? 0
    this.#canvas.style.height = `${this.#top(total) + ROW}px`
    for (const b of this.#blocks) b.element.style.transform = `translateY(${this.#top(b.row) + ROW}px)`
    this.#rows.forEach((row, i) => this.#place(row, this.#first + i))
    this.#draw()
  }

  #place(row: Row, index: number) {
    row.element.style.transform = `translateY(${this.#top(index)}px)`
  }

  #draw() {
    const total = this.#content?.rows.length ?? 0
    const y = this.#scroller.scrollTop
    const first = Math.max(0, Math.min(this.#rowAt(y) - OVERSCAN, total))
    const last = Math.min(total, this.#rowAt(y + this.#height) + OVERSCAN + 1)
    const count = Math.max(0, last - first)
    let start = this.#first
    const rows = this.#rows
    const update = (row: Row, index: number) => {
      this.#place(row, index)
      this.#fill(row, index)
    }

    if (first >= start + rows.length || last <= start) {
      // A jump: nothing on screen can be kept, so every row is refilled where it is.
      start = first
      rows.forEach((row, i) => i < count && update(row, start + i))
    }
    // Rows stay in reading order in the page, so selecting and copying across them works.
    while (start < first && rows.length) {
      const row = rows.shift()!
      start++
      const end = start + rows.length
      if (end < last) {
        rows.push(row)
        this.#canvas.append(row.element)
        update(row, end)
      } else row.element.remove()
    }
    while (start > first) {
      const spare = start + rows.length > last ? rows.pop()! : this.#create()
      start--
      this.#canvas.insertBefore(spare.element, rows[0]?.element ?? null)
      rows.unshift(spare)
      update(spare, start)
    }
    while (rows.length > count) rows.pop()!.element.remove()
    while (rows.length < count) {
      const row = this.#create()
      this.#canvas.append(row.element)
      rows.push(row)
      update(row, start + rows.length - 1)
    }
    this.#first = start
  }

  #create(): Row {
    const make = (): Cell => {
      const cell = element('div', s.cell)
      const number = element('span', s.number)
      const code = element('span', s.code)
      cell.append(number, code)
      return { cell, number, code, doc: null, side: 'after', line: -1 }
    }
    const split = this.#content!.split
    const row: Row = { element: element('div', s.row), cells: split ? [make(), make()] : [make()], index: -1 }
    row.element.append(...row.cells.map(c => c.cell))
    return row
  }

  #fill(row: Row, index: number) {
    row.index = index
    const { rows, before, after, split, signs } = this.#content!
    const kind = rows.kind[index]
    if (kind === RowKind.gap) {
      set(row.element, s.row, s.gap)
      row.cells.forEach((c, i) => {
        c.doc = null
        c.line = -1
        set(c.cell, split ? s.cellSplit : s.cell)
        set(c.number, s.number)
        set(c.code, s.code)
        c.number.textContent = ''
        c.code.textContent = i ? '' : `${rows.hidden[index]} unchanged lines`
      })
      return
    }
    set(row.element, s.row, index === this.#flash && s.flash)
    const b = rows.before[index]
    const a = rows.after[index]
    const run = this.#changes[this.#change]
    const current = !!run && index >= run[0] && index <= run[1]
    if (split) {
      this.#cell(row.cells[0], before, 'before', b, kind === RowKind.changed && b >= 0 ? 'removed' : null, signs)
      this.#cell(row.cells[1], after, 'after', a, kind === RowKind.changed && a >= 0 ? 'added' : null, signs)
    } else if (kind === RowKind.removed) this.#cell(row.cells[0], before, 'before', b, 'removed', signs)
    else this.#cell(row.cells[0], after, 'after', a, kind === RowKind.added ? 'added' : null, signs)
    if (current || (index === this.#flash && kind !== RowKind.same)) row.cells[0].number.classList.add(...CURRENT)
  }

  #cell(c: Cell, doc: Doc | null, side: Side, line: number, change: 'added' | 'removed' | null, signs: boolean) {
    c.doc = line < 0 ? null : doc
    c.side = side
    c.line = line
    const split = this.#content!.split
    set(c.cell, split ? s.cellSplit : s.cell, change && s[change], split && line < 0 && s.empty)
    set(c.number, s.number, change && s[change])
    set(c.code, s.code, split && s.codeSplit)
    c.number.textContent = line < 0 ? '' : String(line + 1)
    c.number.dataset.sign = signs && !split && change ? (change === 'added' ? '+' : '−') : ''
    if (line < 0 || !doc) return void (c.code.textContent = '')

    const full = doc.lines[line]
    const text = full.length > MAX_COLUMNS ? full.slice(0, MAX_COLUMNS) + '…' : full
    const nodes: (string | Node)[] = []
    let at = 0
    if (doc.tokens) {
      const { data, index } = doc.tokens
      for (let i = index[line]; i < index[line + 1]; i += 3) {
        const from = data[i]
        if (from >= text.length) break
        if (from > at) nodes.push(text.slice(at, from))
        at = Math.min(data[i + 1], text.length)
        const span = document.createElement('span')
        span.className = TOKEN[data[i + 2]]
        span.textContent = text.slice(from, at)
        nodes.push(span)
      }
    }
    if (at < text.length) nodes.push(text.slice(at))
    c.code.replaceChildren(...nodes)
  }

  #cellAt(target: EventTarget | null) {
    for (const row of this.#rows) if (row.element.contains(target as Node)) return { row, cell: row.cells.find(c => c.cell.contains(target as Node)) }
    return null
  }

  #spotAt(e: MouseEvent): Spot | null {
    const cell = this.#cellAt(e.target)?.cell
    if (!cell?.doc || !cell.code.contains(e.target as Node) || !this.#events.canLink(cell.doc)) return null
    const caret = caretAt(e.clientX, e.clientY)
    if (!caret || !cell.code.contains(caret.node)) return null
    const column = columnOf(cell.code, caret.node, caret.offset)
    const name = cell.doc.nameAt(cell.line, column)
    if (!name) return null
    const range = rangeOf(cell.code, name.start, name.end)
    const rect = range?.getBoundingClientRect()
    if (!range || !rect || e.clientX < rect.left - 1 || e.clientX > rect.right + 1) return null
    mark(range)
    return { doc: cell.doc, side: cell.side, line: cell.line, ...name, rect }
  }

  #move(e: MouseEvent) {
    if (e.buttons) return this.#setSpot(null)
    this.#setSpot(this.#spotAt(e))
  }

  #setSpot(spot: Spot | null) {
    const old = this.#spot
    if (old?.doc === spot?.doc && old?.line === spot?.line && old?.start === spot?.start) return
    this.#spot = spot
    this.#canvas.style.cursor = spot ? 'pointer' : ''
    if (!spot) mark(null)
    clearTimeout(this.#hoverTimer)
    this.#hoverTimer = window.setTimeout(() => this.#events.hover(spot), spot ? 250 : 120)
  }

  #click(e: MouseEvent) {
    if (!getSelection()?.isCollapsed) return
    const at = this.#cellAt(e.target)
    if (!at) return
    const { rows } = this.#content!
    if (rows.kind[at.row.index] === RowKind.gap) return this.#events.gap(rows.after[at.row.index])
    const { cell } = at
    if (cell?.doc && cell.number.contains(e.target as Node)) return this.#events.line(cell.doc, cell.side, cell.line)
    const spot = this.#spotAt(e)
    if (spot) {
      clearTimeout(this.#hoverTimer)
      this.#events.hover(null)
      this.#events.open(spot)
    }
  }
}

interface Row {
  element: HTMLElement
  cells: Cell[]
  index: number
}
interface Cell {
  cell: HTMLElement
  number: HTMLElement
  code: HTMLElement
  doc: Doc | null
  side: Side
  line: number
}

function caretAt(x: number, y: number) {
  const p = document.caretPositionFromPoint?.(x, y)
  if (p) return { node: p.offsetNode, offset: p.offset }
  const r = document.caretRangeFromPoint?.(x, y)
  return r && { node: r.startContainer, offset: r.startOffset }
}

function columnOf(code: Node, node: Node, offset: number) {
  let column = 0
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n === node) return column + offset
    column += n.textContent!.length
  }
  return column
}

function rangeOf(code: Node, start: number, end: number) {
  const range = document.createRange()
  let column = 0
  let begun = false
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const length = n.textContent!.length
    if (!begun && start < column + length) {
      range.setStart(n, start - column)
      begun = true
    }
    if (begun && end <= column + length) {
      range.setEnd(n, end - column)
      return range
    }
    column += length
  }
  return null
}

function mark(range: Range | null) {
  if (!('highlights' in CSS)) return
  if (range) CSS.highlights.set('symbol', new Highlight(range))
  else CSS.highlights.delete('symbol')
}

type Style = stylex.StyleXStyles | false | null | undefined
function element(tag: string, style: Style) {
  const e = document.createElement(tag)
  set(e, style)
  return e
}
function set(e: HTMLElement, ...styles: Style[]) {
  const name = stylex.props(...styles).className ?? ''
  if (e.className !== name) e.className = name
}

const s = stylex.create({
  scroller: { height: '100%', overflow: 'auto', outlineStyle: 'none', overflowAnchor: 'none' },
  scrollerSplit: { overflowX: 'hidden' },
  canvas: { position: 'relative', fontFamily: font.mono, fontSize: 12.5, lineHeight: `${ROW}px`, tabSize: 4, fontVariantLigatures: 'none', contain: 'layout style', marginBlock: 8 },
  probe: { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre' },
  row: { position: 'absolute', insetInline: 0, top: 0, height: ROW, display: 'flex', contain: 'layout style' },
  flash: { backgroundColor: color.accentWash },
  gap: { color: color.quiet, backgroundColor: color.hover, cursor: 'pointer', fontSize: 12 },
  cell: { display: 'flex', flexGrow: 1, minWidth: 0 },
  cellSplit: { display: 'flex', width: '50%', minWidth: 0, overflow: 'hidden' },
  empty: { backgroundColor: color.hover },
  number: {
    position: 'sticky',
    left: 0,
    zIndex: 1,
    flexShrink: 0,
    width: 'var(--gutter)',
    paddingInlineEnd: 20,
    textAlign: 'end',
    color: { default: color.quiet, ':hover': color.accent },
    backgroundColor: color.page,
    userSelect: 'none',
    cursor: 'pointer',
    '::after': { content: 'attr(data-sign)', position: 'absolute', right: 6 },
  },
  /** The change that J and K last moved to. */
  current: { boxShadow: `inset 3px 0 ${color.accent}` },
  code: { whiteSpace: 'pre', flexGrow: 1 },
  codeSplit: { transform: 'translateX(var(--x, 0px))' },
  added: { backgroundColor: color.added },
  removed: { backgroundColor: color.removed },
  bar: { position: 'absolute', bottom: 0, insetInline: 0, overflowX: 'auto', overflowY: 'hidden', scrollbarWidth: 'thin' },
  barFill: { height: 1 },
  block: { position: 'absolute', left: 0, top: 0, width: '100%', zIndex: 2, fontFamily: font.sans },
  keyword: { color: color.keyword },
  string: { color: color.string },
  type: { color: color.type },
  comment: { color: color.quiet },
  heading: { fontWeight: 600 },
})
const CURRENT = (stylex.props(s.current).className ?? '').split(' ').filter(Boolean)
const TOKEN = ['', ...[s.keyword, s.string, s.type, s.comment, s.heading].map(x => stylex.props(x).className ?? '')]

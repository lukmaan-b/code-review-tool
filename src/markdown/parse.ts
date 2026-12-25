import type { SyntaxNode } from '@lezer/common'
import { GFM, parser } from '@lezer/markdown'
import { highlight } from '../highlight/lezer.ts'

/** Text inside a block. HTML and unknown things stay plain text, so nothing in a file can run. */
export type Inline =
  | string
  | { kind: 'strong' | 'em' | 'strike'; kids: Inline[] }
  | { kind: 'link'; href: string; kids: Inline[] }
  | { kind: 'image'; src: string; alt: string }
  | { kind: 'code' | 'html'; text: string }
  | { kind: 'break' }

/** Zero-based first and last lines, for comments. */
interface Lines {
  line: number
  end: number
}
export type Align = 'left' | 'center' | 'right' | undefined
export interface Item extends Lines {
  /** Set for a task. */
  done?: boolean
  blocks: Block[]
}
export type Block = Lines &
  (
    | { kind: 'heading'; level: number; slug: string; kids: Inline[] }
    | { kind: 'paragraph'; kids: Inline[] }
    /** Pieces of text, each with its `TokenStyle`, or 0. */
    | { kind: 'code'; pieces: [text: string, style: number][] }
    | { kind: 'quote'; blocks: Block[] }
    | { kind: 'list'; start: number | null; items: Item[] }
    | { kind: 'table'; align: Align[]; rows: Inline[][][] }
    | { kind: 'html'; text: string }
    | { kind: 'rule' }
  )

const markdown = parser.configure(GFM)
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', larr: '←', rarr: '→', middot: '·', bull: '•', times: '×' }
/** Names people give languages, as file extensions. */
const EXTENSIONS: Record<string, string> = { typescript: 'ts', javascript: 'js', python: 'py', rust: 'rs', golang: 'go', markdown: 'md', 'c++': 'cpp' }
const MARKS = /^(HeaderMark|QuoteMark|ListMark|EmphasisMark|StrikethroughMark|CodeMark|LinkMark|TaskMarker)$/

const unescape = (s: string) => s.replace(/\\([!-/:-@[-`{-~])/g, '$1')
const entity = (s: string) => {
  const code = /^&#(?:x([\da-f]+)|(\d+));$/i.exec(s)
  if (!code) return ENTITIES[s.slice(1, -1)] ?? s
  const n = code[1] ? parseInt(code[1], 16) : +code[2]
  return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : s
}
const address = (s: string) => unescape(s.replace(/^<(.*)>$/s, '$1')).replace(/&[#\w]+;/g, entity)
const label = (s: string) => s.replace(/^\[|\]$/g, '').trim().replace(/\s+/g, ' ').toLowerCase()

export async function parse(source: string): Promise<Block[]> {
  // Settings at the top of a file aren't Markdown. Blanking them keeps every position after them the same.
  const front = /^---\n(?:[\s\S]*?\n)?(?:---|\.\.\.)(?=\n|$)/.exec(source)?.[0]
  const text = front ? front.replace(/[^\n]/g, ' ') + source.slice(front.length) : source
  const top = markdown.parse(text).topNode

  const starts = [0]
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) starts.push(at + 1)
  const lineAt = (offset: number) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const mid = (low + high + 1) >> 1
      if (starts[mid] <= offset) low = mid
      else high = mid - 1
    }
    return low
  }
  const linesOf = (n: SyntaxNode): Lines => ({ line: lineAt(n.from), end: lineAt(Math.max(n.from, n.to - 1)) })
  const slice = (n: { from: number; to: number }) => text.slice(n.from, n.to)

  const links = new Map<string, string>()
  top.cursor().iterate(n => {
    if (n.name !== 'LinkReference') return
    const name = n.node.getChild('LinkLabel')
    const url = n.node.getChild('URL')
    if (name && url && !links.has(label(slice(name)))) links.set(label(slice(name)), address(slice(url)))
  })

  const slugs = new Map<string, number>()
  /** The name GitHub gives a heading, which links inside a page use. */
  const slugOf = (kids: Inline[]) => {
    const slug = plain(kids).toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-')
    const seen = slugs.get(slug) ?? 0
    slugs.set(slug, seen + 1)
    return seen ? `${slug}-${seen}` : slug
  }

  /** The text of a node without the marks inside it, such as the `>` of a quote it runs through. */
  function bare(n: SyntaxNode) {
    let out = ''
    let at = n.from
    for (let c = n.firstChild; c; c = c.nextSibling)
      if (MARKS.test(c.name)) {
        out += text.slice(at, c.from)
        at = c.to
      }
    return out + text.slice(at, n.to)
  }

  function inline(n: SyntaxNode, from = n.from, to = n.to): Inline[] {
    const out: Inline[] = []
    const add = (s: string) => {
      if (!s) return
      if (typeof out.at(-1) === 'string') out.push((out.pop() as string) + s)
      else out.push(s)
    }
    let at = from
    for (let c = n.firstChild; c; c = c.nextSibling) {
      if (c.from < at || c.to > to) continue
      add(text.slice(at, c.from))
      at = c.to
      if (c.name === 'Escape') add(slice(c).slice(1))
      else if (c.name === 'Entity') add(entity(slice(c)))
      else if (c.name === 'StrongEmphasis') out.push({ kind: 'strong', kids: inline(c) })
      else if (c.name === 'Emphasis') out.push({ kind: 'em', kids: inline(c) })
      else if (c.name === 'Strikethrough') out.push({ kind: 'strike', kids: inline(c) })
      else if (c.name === 'InlineCode') out.push({ kind: 'code', text: bare(c).replace(/\n/g, ' ').replace(/^ (.*[^ ].*) $/, '$1') })
      else if (c.name === 'HardBreak') out.push({ kind: 'break' })
      else if (c.name === 'URL') out.push({ kind: 'link', href: bareLink(slice(c)), kids: [slice(c)] })
      else if (c.name === 'Autolink') out.push({ kind: 'link', href: bareLink(bare(c)), kids: [bare(c)] })
      else if (c.name === 'HTMLTag' && /^<br\s*\/?>$/i.test(slice(c))) out.push({ kind: 'break' })
      else if (c.name === 'HTMLTag' || c.name === 'Comment' || c.name === 'ProcessingInstruction') out.push({ kind: 'html', text: slice(c) })
      else if (c.name === 'Link' || c.name === 'Image') link(c).forEach(k => (typeof k === 'string' ? add(k) : out.push(k)))
      else if (!MARKS.test(c.name)) add(slice(c))
    }
    add(text.slice(at, to))
    return out
  }

  function link(n: SyntaxNode): Inline[] {
    const [open, close] = n.getChildren('LinkMark')
    const url = n.getChild('URL')
    const named = n.getChild('LinkLabel')
    if (!open || !close) return [slice(n)]
    const kids = inline(n, open.to, close.from)
    const name = named && label(slice(named)) ? slice(named) : text.slice(open.to, close.from)
    const href = close.nextSibling?.name === 'LinkMark' ? address(url ? slice(url) : '') : links.get(label(name))
    // Square brackets that lead nowhere are only square brackets.
    if (href === undefined) return [slice(open), ...kids, text.slice(close.from, n.to)]
    return n.name === 'Image' ? [{ kind: 'image', src: href, alt: plain(kids) }] : [{ kind: 'link', href, kids }]
  }

  async function blocks(parent: SyntaxNode): Promise<Block[]> {
    const out: Block[] = []
    for (let n = parent.firstChild; n; n = n.nextSibling) {
      const lines = linesOf(n)
      const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name)
      if (heading) {
        const kids = trim(inline(n))
        out.push({ ...lines, kind: 'heading', level: +heading[1], slug: slugOf(kids), kids })
      } else if (n.name === 'Paragraph') out.push({ ...lines, kind: 'paragraph', kids: trim(inline(n)) })
      else if (n.name === 'Task') out.push({ ...lines, kind: 'paragraph', kids: trim(inline(n)) })
      else if (n.name === 'FencedCode' || n.name === 'CodeBlock') {
        const info = n.getChild('CodeInfo')
        out.push({ ...lines, kind: 'code', pieces: await colour(info ? slice(info) : '', n.getChildren('CodeText').map(slice).join('')) })
      } else if (n.name === 'Blockquote') out.push({ ...lines, kind: 'quote', blocks: await blocks(n) })
      else if (n.name === 'BulletList' || n.name === 'OrderedList') {
        const items: Item[] = []
        for (const item of n.getChildren('ListItem')) {
          const marker = item.getChild('Task')?.getChild('TaskMarker')
          items.push({ ...linesOf(item), done: marker ? /x/i.test(slice(marker)) : undefined, blocks: await blocks(item) })
        }
        const mark = n.firstChild?.getChild('ListMark')
        out.push({ ...lines, kind: 'list', start: n.name === 'OrderedList' && mark ? parseInt(slice(mark)) : null, items })
      } else if (n.name === 'Table') out.push({ ...lines, kind: 'table', ...table(n) })
      else if (n.name === 'HorizontalRule') out.push({ ...lines, kind: 'rule' })
      else if (/^(HTMLBlock|CommentBlock|ProcessingInstructionBlock)$/.test(n.name)) out.push({ ...lines, kind: 'html', text: bare(n) })
    }
    return out
  }

  function table(n: SyntaxNode) {
    const line = n.getChild('TableDelimiter')
    const align = (line ? slice(line) : '').replace(/^\s*\||\|\s*$/g, '').split('|').map((c): Align => {
      const [, left, right] = /^\s*(:?)-+(:?)\s*$/.exec(c) ?? []
      return left && right ? 'center' : right ? 'right' : left ? 'left' : undefined
    })
    const rows = [...n.getChildren('TableHeader'), ...n.getChildren('TableRow')].map(row => {
      const cells: Inline[][] = []
      let cell: Inline[] | null = null
      for (let c = row.firstChild; c; c = c.nextSibling) {
        if (c.name === 'TableCell') cell = trim(inline(c))
        else if (c.name === 'TableDelimiter' && c.from > row.from) {
          // An empty cell has no node of its own.
          cells.push(cell ?? [])
          cell = null
        }
      }
      if (cell) cells.push(cell)
      return align.map((_, i) => cells[i] ?? [])
    })
    return { align, rows }
  }

  const out = await blocks(top)
  if (front) out.unshift({ kind: 'code', line: 0, end: lineAt(front.length - 1), pieces: await colour('yaml', front.split('\n').slice(1, -1).join('\n')) })
  return out
}

const bareLink = (s: string) => (/^[a-z][a-z\d+.-]*:/i.test(s) ? s : s.includes('@') && !s.includes('/') ? `mailto:${s}` : `https://${s}`)

export const plain = (kids: Inline[]): string =>
  kids.map(k => (typeof k === 'string' ? k : 'kids' in k ? plain(k.kids) : 'alt' in k ? k.alt : 'text' in k ? k.text : ' ')).join('')

function trim(kids: Inline[]) {
  if (typeof kids[0] === 'string') kids[0] = kids[0].trimStart()
  const last = kids.length - 1
  if (typeof kids[last] === 'string') kids[last] = kids[last].trimEnd()
  return kids.filter(k => k !== '')
}

async function colour(info: string, text: string): Promise<[string, number][]> {
  const name = info.trim().split(/[\s{,]/)[0].toLowerCase()
  const tokens = name ? await highlight(`x.${EXTENSIONS[name] ?? name}`, text).catch(() => null) : null
  if (!tokens) return [[text, 0]]
  const out: [string, number][] = []
  const { data, index } = tokens
  text.split('\n').forEach((line, n) => {
    let at = 0
    for (let i = index[n]; i < index[n + 1]; i += 3) {
      if (data[i] > at) out.push([line.slice(at, data[i]), 0])
      out.push([line.slice(data[i], data[i + 1]), data[i + 2]])
      at = data[i + 1]
    }
    out.push([line.slice(at) + (n < index.length - 2 ? '\n' : ''), 0])
  })
  return out.filter(([s]) => s)
}

import * as stylex from '@stylexjs/stylex'
import { batch } from '@preact/signals'
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Version } from '../core/contracts.ts'
import { linkFrom } from '../markdown/links.ts'
import type { Block, Inline, Item } from '../markdown/parse.ts'
import { fail, graph, highlighter, position, source, type Stop, target, trail } from '../state.ts'
import { Icon } from './parts.tsx'
import { motion } from './motion.ts'
import { color, font } from './tokens.stylex.ts'

/** Something shown under the block that holds a line, such as a comment. */
export interface Note {
  key: string
  line: number
  content: ComponentChildren
}
interface Props {
  stop: Stop
  index: number
  text: string
  notes: Note[]
  /** Starts a comment on a zero-based line. */
  comment: (line: number) => void
}

/** A Markdown file as a page. Everything is drawn from plain data, so nothing written in the file can run. */
export function Page({ stop, index, text, notes, comment }: Props) {
  const scroller = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState<{ stop: Stop; blocks: Block[] } | null>(null)
  useEffect(() => {
    const cancel = new AbortController()
    highlighter.markdown(text, cancel.signal).then(blocks => cancel.signal.aborted || setPage({ stop, blocks }), fail)
    return () => cancel.abort()
  }, [stop, text])

  const show = (find: string) => scroller.current!.querySelector(find)?.scrollIntoView({ block: 'start' })
  const goTo = (anchor: string) => (anchor ? show(`[data-slug="${CSS.escape(anchor.toLowerCase())}"]`) : scroller.current!.scrollTo(0, 0))
  const placed = useRef<Stop | null>(null)
  useLayoutEffect(() => {
    if (!page) return
    if (placed.current !== page.stop) {
      placed.current = page.stop
      scroller.current!.scrollTop = page.stop.pageTop ?? 0
      if (page.stop.pageTop === undefined && page.stop.anchor) goTo(page.stop.anchor)
    }
  }, [page])

  const wanted = target.value?.path === stop.path && index === position.value ? target.value.line : null
  const at = useMemo(() => {
    const starts = (page?.blocks ?? []).flatMap(b => (b.kind === 'list' ? b.items.map(i => i.line) : b.line))
    /** The block a line is in: the last one that starts by then. */
    return (line: number) => starts.findLast(s => s <= line) ?? starts[0]
  }, [page])
  useEffect(() => {
    if (wanted === null || page?.stop !== stop) return
    scroller.current!.querySelector(`[data-line="${at(wanted)}"]`)?.scrollIntoView({ block: 'center' })
    target.value = null
  }, [wanted, page])

  const open = async (path: string, anchor: string) => {
    try {
      const paths = await source.files(stop.version)
      const readme = `${path}/readme.md`.replace(/^\//, '').toLowerCase()
      const found = paths.includes(path) ? path : paths.find(p => p.toLowerCase() === readme)
      if (!found) throw new Error(`${path || 'That folder'} can’t be opened, because it isn’t a file in this project`)
      const line = /^L(\d+)/.exec(anchor)
      batch(() => {
        trail.value = [...trail.peek().slice(0, index + 1), { path: found, version: stop.version, offset: null, name: found.slice(found.lastIndexOf('/') + 1), anchor }]
        position.value = index + 1
        graph.value = false
        target.value = line ? { path: found, line: +line[1] - 1 } : null
      })
    } catch (e) {
      fail(e)
    }
  }

  const context: Context = { stop, open, goTo }
  const extras = (line: number, inList = false): ComponentChildren => {
    const here = notes.filter(n => at(n.line) === line)
    return (
      <>
        <button type="button" aria-label="Comment on this part" title="Comment" onClick={() => comment(line)} {...stylex.attrs(s.comment, motion.tint, inList && s.inList, here.length > 0 && s.has)}>
          <Icon name="comment" />
        </button>
        {here.map(n => (
          <div key={n.key} {...stylex.attrs(s.note)}>
            {n.content}
          </div>
        ))}
      </>
    )
  }
  return (
    <div ref={scroller} tabIndex={0} role="document" aria-label={stop.name} onScroll={e => placed.current === stop && (stop.pageTop = e.currentTarget.scrollTop)} {...stylex.attrs(s.scroller)}>
      {page && (
        // Comments leave room for line numbers, which a page doesn't have.
        <article style={{ '--gutter': '12px' }} {...stylex.attrs(s.article, motion.fade)}>
          {page.blocks.map(b => (
            <div key={b.line} data-line={b.kind === 'list' ? undefined : b.line} {...stylex.attrs(s.unit, b.kind !== 'list' && stylex.defaultMarker())}>
              {b.kind === 'list' ? <List list={b} context={context} extras={extras} /> : <BlockView block={b} context={context} />}
              {b.kind !== 'list' && extras(b.line)}
            </div>
          ))}
        </article>
      )}
    </div>
  )
}

interface Context {
  stop: Stop
  linked?: boolean
  open: (path: string, anchor: string) => void
  goTo: (anchor: string) => void
}

function BlockView({ block: b, context }: { block: Block; context: Context }) {
  switch (b.kind) {
    case 'heading': {
      const H = `h${b.level}` as 'h1'
      return (
        <H data-slug={b.slug} {...stylex.attrs(s.heading, b.level === 1 ? s.h1 : b.level === 2 ? s.h2 : s.h3)}>
          <Text kids={b.kids} context={context} />
        </H>
      )
    }
    case 'paragraph':
      return (
        <p {...stylex.attrs(s.paragraph)}>
          <Text kids={b.kids} context={context} />
        </p>
      )
    case 'code':
      return (
        <pre {...stylex.attrs(s.pre)}>
          {b.pieces.map(([text, style], i) => (style ? <span key={i} {...stylex.attrs(COLOURS[style])}>{text}</span> : text))}
        </pre>
      )
    case 'quote':
      return (
        <blockquote {...stylex.attrs(s.quote)}>
          {b.blocks.map(x => (
            <BlockView key={x.line} block={x} context={context} />
          ))}
        </blockquote>
      )
    case 'list':
      return <List list={b} context={context} />
    case 'table':
      return (
        <div {...stylex.attrs(s.wide)}>
          <table {...stylex.attrs(s.table)}>
            {b.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => {
                  const Cell = i ? 'td' : 'th'
                  return (
                    <Cell key={j} {...stylex.attrs(s.cell, !i && s.headCell, b.align[j] === 'center' && s.center, b.align[j] === 'right' && s.end)}>
                      <Text kids={cell} context={context} />
                    </Cell>
                  )
                })}
              </tr>
            ))}
          </table>
        </div>
      )
    case 'html':
      return <pre {...stylex.attrs(s.pre, s.html)}>{b.text}</pre>
    case 'rule':
      return <hr {...stylex.attrs(s.rule)} />
  }
}

function List({ list, context, extras }: { list: Extract<Block, { kind: 'list' }>; context: Context; extras?: (line: number, inList: boolean) => ComponentChildren }) {
  const Tag = list.start === null ? 'ul' : 'ol'
  return (
    <Tag start={list.start ?? undefined} {...stylex.attrs(s.list)}>
      {list.items.map((item: Item) => (
        <li key={item.line} data-line={extras && item.line} {...stylex.attrs(s.item, item.done !== undefined && s.task, !!extras && stylex.defaultMarker())}>
          {item.done !== undefined && <input type="checkbox" checked={item.done} disabled aria-label={item.done ? 'Done' : 'Not done'} {...stylex.attrs(s.box)} />}
          {item.blocks.map(b =>
            b.kind === 'paragraph' ? (
              <p key={b.line} {...stylex.attrs(s.paragraph, s.close)}>
                <Text kids={b.kids} context={context} />
              </p>
            ) : (
              <BlockView key={b.line} block={b} context={context} />
            ),
          )}
          {extras?.(item.line, true)}
        </li>
      ))}
    </Tag>
  )
}

function Text({ kids, context }: { kids: Inline[]; context: Context }): ComponentChildren {
  return kids.map((k, i) => {
    if (typeof k === 'string') return k
    switch (k.kind) {
      case 'strong':
        return <strong key={i} {...stylex.attrs(s.strong)}><Text kids={k.kids} context={context} /></strong>
      case 'em':
        return <em key={i}><Text kids={k.kids} context={context} /></em>
      case 'strike':
        return <s key={i}><Text kids={k.kids} context={context} /></s>
      case 'code':
        return <code key={i} {...stylex.attrs(s.code)}>{k.text}</code>
      case 'html':
        return <code key={i} {...stylex.attrs(s.code, s.html)}>{k.text}</code>
      case 'break':
        return <br key={i} />
      case 'image':
        return <Picture key={i} src={k.src} alt={k.alt} stop={context.stop} linked={context.linked} />
      case 'link': {
        const to = linkFrom(context.stop.path, k.href)
        const text = <Text kids={k.kids} context={{ ...context, linked: true }} />
        if (!to) return <span key={i} title={k.href}>{text}</span>
        if (to.kind === 'web')
          return (
            <a key={i} href={to.href} title={to.href} target="_blank" rel="noopener noreferrer" {...stylex.attrs(s.link)}>
              {text}
            </a>
          )
        const go = () => (to.kind === 'file' ? context.open(to.path, to.anchor) : context.goTo(to.anchor))
        // Not a button, because browsers don't break a button's text across lines.
        return (
          <span key={i} role="link" tabIndex={0} title={to.kind === 'file' ? to.path : undefined} onClick={go} onKeyDown={e => e.key === 'Enter' && go()} {...stylex.attrs(s.link)}>
            {text}
          </span>
        )
      }
    }
  })
}

const PICTURES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon' }

/** A picture in the project. One on the web is named but not loaded, since loading it would tell its site about you. */
function Picture({ src, alt, stop, linked }: { src: string; alt: string; stop: Stop; linked?: boolean }) {
  const to = linkFrom(stop.path, src)
  const path = to?.kind === 'file' ? to.path : null
  const [data, setData] = useState('')
  useEffect(() => {
    let live = true
    setData('')
    if (path) picture(stop.version, path).then(d => live && setData(d), () => {})
    return () => void (live = false)
  }, [stop, path])
  if (data) return <img src={data} alt={alt} {...stylex.attrs(s.picture)} />
  const name = alt || src.slice(src.lastIndexOf('/') + 1)
  if (to?.kind !== 'web') return <span title={src} {...stylex.attrs(s.missing)}>Picture: {name}</span>
  const look = stylex.attrs(s.missing)
  // Inside a link, the link itself is what opens.
  if (linked) return <span title={src} {...look}>Picture on the web: {name}</span>
  return (
    <a href={to.href} title={to.href} target="_blank" rel="noopener noreferrer" {...look}>
      Picture on the web: {name}
    </a>
  )
}

async function picture(version: Version, path: string): Promise<string> {
  const type = PICTURES[path.slice(path.lastIndexOf('.') + 1).toLowerCase()]
  const bytes = type && (await source.bytes(version, path))
  if (!bytes) return ''
  return new Promise((done, failed) => {
    const reader = new FileReader()
    reader.onload = () => done(reader.result as string)
    reader.onerror = failed
    reader.readAsDataURL(new Blob([bytes], { type }))
  })
}

const s = stylex.create({
  scroller: { position: 'absolute', inset: 0, overflowY: 'auto', scrollbarWidth: 'thin', backgroundColor: color.page, outlineWidth: 0 },
  article: { maxWidth: 800, paddingBlockStart: 8, paddingBlockEnd: '30vh', paddingInlineEnd: 28, fontSize: 14, lineHeight: 1.65, overflowWrap: 'anywhere' },
  /** Blocks far off screen aren't laid out, so long files open quickly. */
  unit: { position: 'relative', paddingInlineStart: 44, contentVisibility: 'auto', containIntrinsicBlockSize: 'auto 60px' },
  comment: {
    position: 'absolute',
    top: 0,
    left: 10,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 24,
    height: 24,
    padding: 0,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { default: 'transparent', ':hover': color.hover },
    color: color.quiet,
    cursor: 'pointer',
    opacity: { default: 0, [stylex.when.ancestor(':hover')]: 1, ':focus-visible': 1 },
    outlineOffset: -2,
    outlineWidth: { default: 0, ':focus-visible': 2 }, outlineStyle: 'solid', outlineColor: color.accent,
  },
  /** In a list it lines up with the ones beside other blocks. */
  inList: { left: -58 },
  has: { opacity: 1, color: color.accent },
  note: { marginBlockEnd: 12 },
  heading: { marginBlockStart: 0, marginBlockEnd: 8, fontWeight: 600, lineHeight: 1.35 },
  h1: { fontSize: 24, paddingBlockStart: 12 },
  h2: { fontSize: 19, paddingBlockStart: 18 },
  h3: { fontSize: 15, paddingBlockStart: 12 },
  strong: { fontWeight: 600 },
  paragraph: { marginBlockStart: 0, marginBlockEnd: 12 },
  close: { marginBlockEnd: 4 },
  pre: { marginBlockStart: 0, marginBlockEnd: 14, paddingBlock: 10, paddingInline: 14, borderRadius: 8, overflowX: 'auto', scrollbarWidth: 'thin', overflowWrap: 'normal', backgroundColor: color.hover, fontFamily: font.mono, fontSize: 13, lineHeight: 1.6 },
  code: { paddingBlock: 1, paddingInline: 5, borderRadius: 4, backgroundColor: color.hover, fontFamily: font.mono, fontSize: '0.92em' },
  html: { color: color.quiet, whiteSpace: 'pre-wrap' },
  quote: { marginBlockStart: 0, marginBlockEnd: 12, marginInline: 0, paddingInlineStart: 14, borderInlineStartWidth: 2, borderInlineStartStyle: 'solid', borderInlineStartColor: color.strong, color: color.quiet },
  list: { marginBlockStart: 0, marginBlockEnd: 12, paddingInlineStart: 24 },
  item: { position: 'relative' },
  task: { listStyleType: 'none' },
  box: { float: 'left', marginBlockStart: 5, marginInlineStart: -20, marginInlineEnd: 0 },
  wide: { overflowX: 'auto', scrollbarWidth: 'thin', marginBlockEnd: 14 },
  table: { borderCollapse: 'collapse', overflowWrap: 'normal' },
  cell: { paddingBlock: 6, paddingInlineStart: 0, paddingInlineEnd: 24, textAlign: 'start', verticalAlign: 'top', borderBlockEndWidth: 1, borderBlockEndStyle: 'solid', borderBlockEndColor: color.line },
  headCell: { fontWeight: 600, borderBlockEndColor: color.strong },
  center: { textAlign: 'center' },
  end: { textAlign: 'end' },
  rule: { marginBlock: 20, borderWidth: 0, borderBlockStartWidth: 1, borderBlockStartStyle: 'solid', borderBlockStartColor: color.line },
  link: { color: color.accent, textDecorationLine: { default: 'none', ':hover': 'underline' }, cursor: 'pointer', borderRadius: 2, outlineWidth: { default: 0, ':focus-visible': 2 }, outlineStyle: 'solid', outlineColor: color.accent },
  picture: { maxWidth: '100%', maxHeight: 420, verticalAlign: 'middle' },
  missing: { paddingInline: 8, paddingBlock: 2, borderWidth: 1, borderStyle: 'dashed', borderColor: color.strong, borderRadius: 6, fontSize: 12, color: color.quiet },
  keyword: { color: color.keyword },
  string: { color: color.string },
  type: { color: color.type },
  quiet: { color: color.quiet },
})
/** In the order of `TokenStyle`. */
const COLOURS = [null, s.keyword, s.string, s.type, s.quiet, s.strong]

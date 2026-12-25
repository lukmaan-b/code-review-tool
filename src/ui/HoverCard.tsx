import * as stylex from '@stylexjs/stylex'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Hover, Opened, Tokens } from '../core/contracts.ts'
import { fail, highlighter, language } from '../state.ts'
import type { Spot } from '../view/codeView.ts'
import { Button, Icon } from './parts.tsx'
import { motion } from './motion.ts'
import { color, font } from './tokens.stylex.ts'

/** What a name is, shown beside it while the pointer rests there. */
export function HoverCard({ spot, data, uses, enter, leave }: { spot: Spot; data: Hover; uses: number | null; enter: () => void; leave: () => void }) {
  const { opened, deeper, shallower } = useLevels(spot)
  const text = opened?.text ?? data.signature
  // Colouring needs whole code, so a bare type is wrapped in a declaration that isn't shown.
  const prefix = /^(export |declare |abstract |type |interface |class |enum |const )/.test(text) ? '' : 'let x: '
  const [colours, setColours] = useState<{ text: string; tokens: Tokens | null } | null>(null)
  useEffect(() => {
    let live = true
    highlighter.highlight('x.ts', prefix + text).then(tokens => live && setColours({ text, tokens }), () => {})
    return () => {
      live = false
    }
  }, [text])
  const card = useRef<HTMLDivElement>(null)
  const latest = useRef<HTMLSpanElement>(null)
  const [left, setLeft] = useState(spot.rect.left)
  useLayoutEffect(() => {
    setLeft(Math.max(8, Math.min(spot.rect.left, innerWidth - card.current!.offsetWidth - 8)))
    latest.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [spot, data, text, colours])
  const above = spot.rect.bottom + 220 > innerHeight && spot.rect.top > 260
  const room = (above ? spot.rect.top : innerHeight - spot.rect.bottom) - 12

  const pieces = colour(text, colours?.text === text ? colours.tokens : null, prefix.length)
  const arrow = mainArrow(text)
  const show = (from: number, to: number) =>
    pieces.map(p => {
      const [start, end] = [Math.max(p.start, from), Math.min(p.end, to)]
      const part = text.slice(start, end)
      const shown = start <= arrow && arrow < end ? part.slice(0, arrow - start) + '→' + part.slice(arrow - start + 2) : part
      return start < end && <span {...stylex.attrs(p.style)}>{shown}</span>
    })
  return (
    <div
      ref={card}
      role="tooltip"
      onMouseEnter={enter}
      onMouseLeave={leave}
      {...stylex.attrs(s.card, motion.fade, s.at(left, above ? null : spot.rect.bottom + 4, above ? innerHeight - spot.rect.top + 4 : null, room))}
    >
      <div {...stylex.attrs(s.signature, !!opened && s.tall)}>
        {show(0, opened?.start ?? text.length)}
        {opened && (
          <>
            <span key={`${opened.start}:${opened.end}`} ref={latest} {...stylex.attrs(s.latest, motion.fade)}>
              {show(opened.start, opened.end)}
            </span>
            {show(opened.end, text.length)}
          </>
        )}
      </div>
      {data.docs && <div {...stylex.attrs(s.docs)}>{data.docs}</div>}
      <div {...stylex.attrs(s.foot)}>
        <span {...stylex.attrs(s.where)}>
          {data.definition?.path.replace(/^bundled:\/+/, '')}
          {uses !== null && ` · used ${uses === 1 ? 'once' : `${uses} times`}`}
        </span>
        {(deeper || shallower) && (
          // Pressing these mustn't take the focus from the code.
          <span onMouseDown={e => e.preventDefault()} {...stylex.attrs(s.arrows)}>
            <Button look={s.arrow} aria-label="Open the next type" disabled={!deeper} onClick={deeper}>
              <Icon name="deeper" />
            </Button>
            <Button look={s.arrow} aria-label="Close the last type" disabled={!shallower} onClick={shallower}>
              <Icon name="shallower" />
            </Button>
          </span>
        )}
      </div>
    </div>
  )
}

/** The types opened inside the card, moved through with the down and up arrows. */
function useLevels({ doc, line, start }: Spot) {
  const [levels, setLevels] = useState<Opened[]>([])
  const [more, setMore] = useState(true)
  const [depth, setDepth] = useState(0)
  // Fetch one level ahead, so a press answers at once and the arrows only show when there is something to open.
  useEffect(() => {
    if (!more || levels.length > depth) return
    const cancel = new AbortController()
    const at = { version: doc.version, path: doc.path, offset: doc.starts[line] + start }
    language.openTypes(at, levels.length + 1, cancel.signal).then(
      next => {
        if (cancel.signal.aborted) return
        if (next) setLevels([...levels, next])
        else setMore(false)
      },
      e => {
        if (cancel.signal.aborted) return
        setMore(false)
        fail(e)
      },
    )
    return () => cancel.abort()
  }, [doc, line, start, levels, depth, more])

  const at = Math.min(depth, levels.length)
  // Presses can come faster than levels: one more is remembered and shown when it arrives.
  const down = () => setDepth(d => Math.min(d + 1, levels.length + (more ? 1 : 0)))
  const up = () => setDepth(d => Math.max(Math.min(d, levels.length) - 1, 0))
  useEffect(() => {
    if (!levels.length) return
    const key = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if ((e.target as Element).closest?.('input, textarea')) return
      e.preventDefault()
      if (e.key === 'ArrowDown') down()
      else up()
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [levels, more])
  return { opened: at ? levels[at - 1] : undefined, deeper: at < levels.length ? down : undefined, shallower: at ? up : undefined }
}

/** Where a function's own `=>` is, ahead of what it returns, or -1. */
function mainArrow(text: string) {
  if (!/^[(<]/.test(text)) return -1
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if ('([{'.includes(text[i])) depth++
    else if (')]}'.includes(text[i])) depth--
    else if (!depth && text.startsWith(') => ', i - 1)) return i + 1
  }
  return -1
}

interface Piece {
  start: number
  end: number
  style?: stylex.StyleXStyles
}
/** Splits text into coloured pieces. `skip` is the length of what was coloured in front of it. */
function colour(text: string, tokens: Tokens | null, skip: number): Piece[] {
  if (!tokens) return [{ start: 0, end: text.length }]
  const styles = [undefined, s.keyword, s.string, s.type, s.comment, undefined]
  const out: Piece[] = []
  let at = 0
  let lineStart = 0
  text.split('\n').forEach((line, n) => {
    const shift = lineStart - (n ? 0 : skip)
    for (let i = tokens.index[n]; i < tokens.index[n + 1]; i += 3) {
      const start = tokens.data[i] + shift
      const end = tokens.data[i + 1] + shift
      if (start < at) continue
      out.push({ start: at, end: start }, { start, end, style: styles[tokens.data[i + 2]] })
      at = end
    }
    lineStart += line.length + 1
  })
  return [...out, { start: at, end: text.length }]
}

const s = stylex.create({
  card: {
    position: 'fixed',
    zIndex: 30,
    display: 'flex',
    flexDirection: 'column',
    width: 'max-content',
    maxWidth: 'min(460px, calc(100vw - 16px))',
    paddingBlock: 10,
    paddingInline: 12,
    borderWidth: 1, borderStyle: 'solid', borderColor: color.strong,
    borderRadius: 8,
    backgroundColor: color.raised,
    fontSize: 13,
    lineHeight: 1.5,
  },
  at: (left: number, top: number | null, bottom: number | null, maxHeight: number) => ({ left, top, bottom, maxHeight }),
  signature: { fontFamily: font.mono, fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflow: 'auto' },
  tall: { maxHeight: 420 },
  latest: { backgroundColor: color.accentWash },
  docs: { flexShrink: 0, marginTop: 6, whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'auto' },
  foot: { display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0, marginTop: 6, fontSize: 12, color: color.quiet },
  where: { flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' },
  arrows: { display: 'flex', flexShrink: 0, marginBlock: -4, marginInlineEnd: -6 },
  arrow: { height: 24, paddingInline: 5 },
  keyword: { color: color.keyword },
  string: { color: color.string },
  type: { color: color.type },
  comment: { color: color.quiet },
})

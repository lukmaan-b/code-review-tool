import * as stylex from '@stylexjs/stylex'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Neighbours, Place } from '../core/contracts.ts'
import { canLink, changes, current, fail, follow, graph, language, languageState, position, revision, trail } from '../state.ts'
import { Button } from './parts.tsx'
import { motion } from './motion.ts'
import { color } from './tokens.stylex.ts'

const ROW = 56
const BOX = 40
/** The language provider returns at most this many on each side. */
const LIMIT = 40

/** What uses the current symbol or file on the left, and what it uses on the right. */
export function Graph() {
  const stop = current.value!
  const [wholeFile, setWholeFile] = useState(stop.offset === null)
  const [data, setData] = useState<Neighbours | null | undefined>(undefined)
  const byFile = wholeFile || stop.offset === null
  const supported = canLink(stop.path)
  useEffect(() => {
    if (!supported) return
    let live = true
    const { version, path, offset } = stop
    const job = byFile ? language.fileNeighbours(version, path) : language.neighbours({ version, path, offset: offset! })
    job.then(d => live && setData(d), e => live && (setData(null), fail(e)))
    return () => {
      live = false
    }
  }, [stop, byFile, supported, revision.value])

  const view = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (view.current) view.current.scrollTop = (view.current.scrollHeight - view.current.clientHeight) / 2
  }, [data])

  const move = (place: Place) => {
    const at = position.peek()
    follow(at, place, stop.version)
    // A file is opened as a whole rather than at a symbol.
    if (byFile) trail.value = trail.peek().map((t, i) => (i === at + 1 ? { ...t, offset: null } : t))
    graph.value = true
  }
  const height = Math.max(3, data?.usedBy.length ?? 0, data?.uses.length ?? 0) * ROW
  const y = (i: number, of: number) => (height - of * ROW) / 2 + i * ROW + ROW / 2
  return (
    <section aria-label="Graph" {...stylex.attrs(s.wrap, motion.fade)}>
      <div {...stylex.attrs(s.head)}>
        <Button look={s.small} pressed={!byFile} disabled={stop.offset === null} title={stop.offset === null ? 'Click a name in the code first' : undefined} onClick={() => setWholeFile(false)}>
          Symbol
        </Button>
        <Button look={s.small} pressed={byFile} onClick={() => setWholeFile(true)}>
          File
        </Button>
      </div>
      {!supported ? (
        <p {...stylex.attrs(s.note)}>The graph works with TypeScript and JavaScript files for now.</p>
      ) : data === undefined ? (
        <p {...stylex.attrs(s.note)}>{languageState.value === 'loading' ? 'Loading TypeScript…' : 'Looking…'}</p>
      ) : !data ? (
        <p {...stylex.attrs(s.note)}>Nothing to show for this {byFile ? 'file' : 'symbol'}.</p>
      ) : (
        <div ref={view} {...stylex.attrs(s.scroll)}>
          <div {...stylex.attrs(s.titles)}>
            <span {...stylex.attrs(s.title)}>{data.usedBy.length ? 'Used by' + first(data.usedBy) : 'Not used by other code here'}</span>
            <span {...stylex.attrs(s.title)} />
            <span {...stylex.attrs(s.title)}>{data.uses.length ? 'Uses' + first(data.uses) : 'Uses nothing else here'}</span>
          </div>
          <div {...stylex.attrs(s.canvas(height))}>
            <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" aria-hidden="true" {...stylex.attrs(s.lines)}>
              {data.usedBy.map((_, i) => (
                <path key={'l' + i} d={curve(30, y(i, data.usedBy.length), 37, height / 2)} vector-effect="non-scaling-stroke" />
              ))}
              {data.uses.map((_, i) => (
                <path key={'r' + i} d={curve(63, height / 2, 70, y(i, data.uses.length))} vector-effect="non-scaling-stroke" />
              ))}
            </svg>
            {data.usedBy.map((p, i) => (
              <Box key={p.path + p.offset} place={p} left={4} top={y(i, data.usedBy.length)} open={() => move(p)} />
            ))}
            <Box place={data.centre} left={37} top={height / 2} centre open={() => (graph.value = false)} />
            {data.uses.map((p, i) => (
              <Box key={p.path + p.offset} place={p} left={70} top={y(i, data.uses.length)} open={() => move(p)} />
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

const first = (list: Place[]) => (list.length >= LIMIT ? ` (first ${LIMIT})` : '')
const curve = (x1: number, y1: number, x2: number, y2: number) => `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`

function Box({ place, left, top, centre, open }: { place: Place; left: number; top: number; centre?: boolean; open: () => void }) {
  const file = place.path.slice(place.path.lastIndexOf('/') + 1)
  const folder = place.path.split('/').slice(-3, -1).join('/')
  return (
    <button type="button" title={`${place.path}${centre ? '\nOpen the code' : ''}`} onClick={open} {...stylex.attrs(s.box, s.at(left, top - BOX / 2), centre && s.centre)}>
      <span {...stylex.attrs(s.name)}>{place.name}</span>
      <span {...stylex.attrs(s.file)}>
        {place.name === file ? folder : file}
        {changes.value.has(place.path) && <span {...stylex.attrs(s.changed)}> changed</span>}
      </span>
    </button>
  )
}

const s = stylex.create({
  wrap: { display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0 },
  head: { display: 'flex', gap: 4, height: 32, alignItems: 'center', paddingInline: 12, flexShrink: 0 },
  small: { height: 24, fontSize: 12 },
  note: { marginInline: 20, color: color.quiet, fontSize: 13 },
  scroll: { flexGrow: 1, overflow: 'auto', display: 'flex', flexDirection: 'column' },
  titles: { position: 'sticky', top: 0, zIndex: 1, backgroundColor: color.page, paddingBlock: 8, display: 'flex', paddingInline: '4%', gap: '7%', fontSize: 12, color: color.quiet },
  title: { width: '26%', textAlign: 'center', flexGrow: 1 },
  canvas: (height: number) => ({ position: 'relative', height, marginBlock: 'auto', flexShrink: 0 }),
  lines: { position: 'absolute', inset: 0, width: '100%', height: '100%', fill: 'none', stroke: color.strong, strokeWidth: 1.3 },
  box: {
    position: 'absolute',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    width: '26%',
    height: BOX,
    paddingInline: 10,
    borderWidth: 1, borderStyle: 'solid', borderColor: color.strong,
    borderRadius: 6,
    backgroundColor: { default: color.page, ':hover': color.hover },
    cursor: 'pointer',
    outlineWidth: { default: 0, ':focus-visible': 2 }, outlineStyle: 'solid', outlineColor: color.accent,
  },
  at: (left: number, top: number) => ({ left: `${left}%`, top }),
  centre: { borderColor: color.accent, backgroundColor: { default: color.accentWash, ':hover': color.accentWash } },
  name: { maxWidth: '100%', fontSize: 13, lineHeight: 1.3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  file: { maxWidth: '100%', fontSize: 11, lineHeight: 1.3, color: color.quiet, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  changed: { color: color.accent },
})

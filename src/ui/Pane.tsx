import * as stylex from '@stylexjs/stylex'
import { render } from 'preact'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Change, Hover, Hunk, Place } from '../core/contracts.ts'
import { addThread, canLink, changes, codeIsVisible, fail, follow, go, highlighter, isPage, language, languageState, locate, position, range, revision, showWait, sideBySide, source, step, stepFile, type Stop, target, threads } from '../state.ts'
import { type Block, CodeView, type Side, type Spot } from '../view/codeView.ts'
import { Doc } from '../view/doc.ts'
import { diffRows, plainRows } from '../view/rows.ts'
import { NewComment, ThreadView } from './Comments.tsx'
import { Button, Icon, later } from './parts.tsx'
import { motion } from './motion.ts'
import type { Note } from './Page.tsx'
import { color, font } from './tokens.stylex.ts'

interface Loaded {
  before: Doc | null
  after: Doc | null
  hunks: Hunk[] | null
  problem?: string
}

/** Its own download, for projects with Markdown to read. */
const LazyPage = later(() => import('./Page.tsx').then(m => m.Page), fail)

/** Never needed before TypeScript has loaded. */
const LazyHoverCard = later(() => import('./HoverCard.tsx').then(m => m.HoverCard), fail)

const isLibrary = (path: string) => path.startsWith('bundled:') || /(^|\/)node_modules\//.test(path)

async function load(stop: Stop, change: Change | undefined): Promise<Loaded> {
  const { from, to } = range.peek()
  if (change && from !== undefined) {
    const { before, after, hunks } = await source.diff(from, to, change)
    const problem = before.problem ?? after.problem
    return {
      before: change.kind === 'added' ? null : new Doc(change.oldPath ?? change.path, from!, before.text),
      after: change.kind === 'removed' ? null : new Doc(change.path, to, after.text),
      hunks,
      problem,
    }
  }
  if (isLibrary(stop.path)) {
    const text = await language.source(stop.version, stop.path)
    return { before: null, after: new Doc(stop.path, stop.version, text ?? ''), hunks: null, problem: text === null ? 'This library file couldn’t be opened.' : undefined }
  }
  const file = await source.read(stop.version, stop.path)
  return { before: null, after: new Doc(stop.path, stop.version, file.text), hunks: null, problem: file.problem }
}

/** Shows one stop of the trail: a file, its changes, or the place a symbol is defined. */
export function Pane({ stop, index, narrow }: { stop: Stop; index: number; narrow?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<CodeView | null>(null)
  const shown = useRef<Stop | null>(null)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set())
  const [writing, setWriting] = useState<{ side: Side; line: number } | null>(null)
  const [hover, setHover] = useState<{ spot: Spot; data: Hover; uses: number | null } | null>(null)
  const [usages, setUsages] = useState<{ name: string; places: Place[] } | null>(null)
  const [uses, setUses] = useState<Place[] | null>(null)
  const overCard = useRef(false)
  const lookup = useRef<AbortController | null>(null)
  const change = changeAt(stop)
  const split = !narrow && !!change && sideBySide.value && change.kind !== 'added' && change.kind !== 'removed'

  const pageSide: Side = loaded?.after ? 'after' : 'before'
  const pageText = loaded?.problem ? '' : loaded?.[pageSide]?.text
  /** Shown as a page, over the code. */
  const paged = !!pageText && isPage(stop.path, !!change)

  const events = useRef({} as ConstructorParameters<typeof CodeView>[1])
  events.current = {
    canLink: doc => canLink(doc.path),
    open: async spot => {
      // Drop any lookup still waiting, so the click is answered first.
      lookup.current?.abort()
      try {
        const at = { version: spot.doc.version, path: spot.doc.path, offset: spot.doc.starts[spot.line] + spot.start }
        const place = await showWait(language.definition(at))
        if (!place) return
        if (place.path === at.path && place.offset === at.offset) return setUsages({ name: place.name, places: await language.references(at) })
        follow(index, place, spot.doc.version)
      } catch (e) {
        fail(e)
      }
    },
    hover: async spot => {
      lookup.current?.abort()
      if (!spot) {
        if (!overCard.current) setHover(null)
        return
      }
      const { signal } = (lookup.current = new AbortController())
      const at = { version: spot.doc.version, path: spot.doc.path, offset: spot.doc.starts[spot.line] + spot.start }
      try {
        const data = await showWait(language.hover(at, signal))
        if (signal.aborted) return
        setHover(data && { spot, data, uses: null })
        if (!data) return
        const refs = await language.references(at, signal)
        if (!signal.aborted) setHover({ spot, data, uses: refs.length })
      } catch (e) {
        fail(e)
      }
    },
    line: (doc, side, line) => {
      if (!isLibrary(doc.path)) setWriting({ side, line })
    },
    gap: line => setOpened(new Set([...opened, line])),
    scroll: () => {
      if (shown.current) shown.current.scrollTop = view.current!.scrollTop
    },
  }

  useEffect(() => {
    const forward = new Proxy({} as (typeof events)['current'], { get: (_, k: keyof (typeof events)['current']) => events.current[k] })
    view.current = new CodeView(host.current!, forward)
    return () => {
      lookup.current?.abort()
      for (const element of holders.current.values()) render(null, element)
      view.current!.destroy()
    }
  }, [])

  // Load the text, keeping what's on screen until the new text is ready.
  useEffect(() => {
    let live = true
    const cancel = new AbortController()
    const { path } = stop
    const loading = load(stop, change).catch((e): Loaded => {
      // Keep what is on screen if this file is on screen; otherwise another file's code would show under this name.
      if (!live || shown.current === stop) throw e
      return { before: null, after: null, hunks: null, problem: e instanceof Error ? e.message : String(e) }
    })
    loading.then(next => {
      if (!live) return
      const old = loaded
      const sameFile = shown.current === stop && old?.after?.path === next.after?.path && old?.before?.path === next.before?.path
      if (sameFile && old!.after?.text === next.after?.text && old!.before?.text === next.before?.text && !old!.hunks === !next.hunks && old!.problem === next.problem) return
      if (!sameFile) {
        setOpened(new Set())
        setWriting(null)
        setUsages(null)
      }
      setHover(null)
      shown.current = stop
      setLoaded(next)
      for (const doc of [next.before, next.after])
        if (doc?.text)
          highlighter.highlight(doc.path, doc.text, cancel.signal).then(tokens => {
            doc.tokens = tokens
            if (live && tokens) view.current?.repaint()
          }, fail)
      codeIsVisible(path)
    }, e => live && fail(e))
    return () => {
      live = false
      cancel.abort()
    }
  }, [stop, changeKey(change), range.value, stop.version === 'working' ? revision.value : 0])

  const mine = useMemo(
    () => threads.value.filter(t => t.path === stop.path && (stop.version === 'working' || stop.version === range.value.to)),
    [threads.value, stop, range.value],
  )
  const placed = useMemo(() => {
    if (!loaded) return []
    return mine.flatMap(thread => {
      const side: Side = thread.side === 'old' && loaded.before ? 'before' : 'after'
      const doc = loaded[side]
      return doc?.lines.length ? [{ thread, side, ...locate(thread, doc.lines) }] : []
    })
  }, [mine, loaded])

  const wanted = target.value?.path === stop.path && index === position.value ? target.value.line : null
  /** A symbol that was followed can be in the old or the new text. */
  const stopSide: Side = change && stop.version !== range.value.to ? 'before' : 'after'
  const stopLine = stop.offset === null ? null : (loaded?.[stopSide]?.lineAt(stop.offset) ?? null)
  const keep = [
    ...placed.map(p => `${p.side}${p.line}`),
    ...(wanted === null ? [] : [`after${wanted}`]),
    ...(stopLine === null ? [] : [`${stopSide}${stopLine}`]),
  ].join()

  // Lay out the rows.
  const last = useRef<Loaded | null>(null)
  useEffect(() => {
    if (!loaded || !view.current) return
    const { before, after, hunks } = loaded
    const kept = new Set(keep.split(','))
    const rows = hunks
      ? diffRows(hunks, before?.lines.length ?? 0, after?.lines.length ?? 0, split, opened, (a, b) => kept.has(`after${a}`) || kept.has(`before${b}`))
      : plainRows(after?.lines.length ?? 0)
    const v = view.current
    const y = v.scrollTop
    v.show({ before, after, rows, split, signs: !!hunks })
    const sameFile = last.current === loaded
    if (sameFile) v.scrollTop = y
    else if (stop.scrollTop !== undefined) v.scrollTop = stop.scrollTop
    else if (stopLine !== null) v.reveal(stopSide, stopLine)
    else v.scrollTop = 0
    if (stop.change !== undefined && Number.isFinite(stop.change)) v.markChange(stop.change)
    if (last.current && !sameFile && last.current.after?.path !== after?.path) v.arrive()
    last.current = loaded
    if (wanted !== null && !paged) {
      v.reveal('after', wanted, sameFile)
      target.value = null
    }
  }, [loaded, split, opened, keep, paged])

  // Move between changes, once this file is the one on screen.
  useEffect(() => {
    const move = step.value
    if (!move || index || narrow || !loaded || shown.current !== stop || !view.current) return
    if (paged) return move.newFile ? void (step.value = null) : stepFile(move.direction)
    const next = view.current.step(move.direction, stop.change ?? -1, move.newFile)
    if (next === null && !move.newFile) return stepFile(move.direction)
    step.value = null
    if (next !== null) stop.change = next
  }, [step.value, loaded, narrow, stop, paged])

  // Get the older text's symbols ready once the reader has settled on this file.
  const { from } = range.value
  const ready = languageState.value === 'ready'
  useEffect(() => {
    if (!ready || !from || !change || change.kind === 'added' || !canLink(stop.path)) return
    const cancel = new AbortController()
    const timer = setTimeout(() => {
      showWait(language.hover({ version: from, path: change.oldPath ?? change.path, offset: 0 }, cancel.signal)).catch(fail)
    }, 1500)
    return () => {
      clearTimeout(timer)
      cancel.abort()
    }
  }, [ready, from, stop, changeKey(change)])

  const notes = useMemo(() => {
    const out: (Note & { side: Side })[] = placed.map(({ thread, side, line, moved }) => ({
      key: thread.id,
      side,
      line,
      content: <ThreadView thread={thread} moved={moved} right={!paged && split && side === 'after'} />,
    }))
    if (writing && loaded?.[writing.side]) {
      const { side, line } = writing
      const lineText = loaded[side]!.lines[line]
      const send = async (text: string) => {
        await addThread({ path: stop.path, line: line + 1, side: side === 'before' ? 'old' : 'new', lineText, text })
        setWriting(null)
      }
      out.push({ key: `new:${side}:${line}`, side, line, content: <NewComment right={!paged && split && side === 'after'} send={send} cancel={() => setWriting(null)} /> })
    }
    return out
  }, [placed, writing, loaded, split, paged])

  // Put comments under their lines.
  const holders = useRef(new Map<string, HTMLElement>())
  useEffect(() => {
    const v = view.current
    if (!v || !loaded) return
    const blocks: Block[] = []
    const used = new Set<string>()
    for (const { key, side, line, content } of paged ? [] : notes) {
      const row = v.rowOf(side, line)
      if (row < 0) continue
      let element = holders.current.get(key)
      if (!element) holders.current.set(key, (element = document.createElement('div')))
      render(content, element)
      used.add(key)
      blocks.push({ key, row, element })
    }
    v.setBlocks(blocks)
    for (const [key, element] of holders.current)
      if (!used.has(key)) {
        render(null, element)
        holders.current.delete(key)
      }
  }, [notes, opened, keep])

  useEffect(() => {
    setUses(null)
    if (stop.offset === null || !canLink(stop.path)) return
    const cancel = new AbortController()
    language.references({ version: stop.version, path: stop.path, offset: stop.offset }, cancel.signal).then(r => cancel.signal.aborted || setUses(r), fail)
    return () => cancel.abort()
  }, [stop, stop.version === 'working' ? revision.value : 0])
  return (
    <section aria-label={stop.name} {...stylex.attrs(s.pane, index > 0 && motion.slide)}>
      <div {...stylex.attrs(s.head)}>
        <span title={stop.path} {...stylex.attrs(s.path)}>
          <bdi>{change?.oldPath ? `${change.oldPath} → ${stop.path}` : stop.path.replace(/^bundled:\/+/, '')}</bdi>
        </span>
        {uses && (
          <Button look={s.small} disabled={!uses.length} aria-expanded={!!usages} onClick={() => setUsages(usages ? null : { name: stop.name, places: uses })}>
            {uses.length ? `Used in ${uses.length} ${uses.length === 1 ? 'place' : 'places'}` : 'Not used elsewhere'}
          </Button>
        )}
        {index > 0 && index === position.value && (
          <Button look={s.small} aria-label="Close side panel" title="Close (Esc)" onClick={() => go(0)}>
            <Icon name="close" />
          </Button>
        )}
      </div>
      {usages && <Usages {...usages} close={() => setUsages(null)} open={p => follow(index, p, stop.version)} />}
      {loaded?.problem && <p {...stylex.attrs(s.message)}>{loaded.problem}</p>}
      {loaded && !loaded.problem && !loaded.after?.text && !loaded.before?.text && <p {...stylex.attrs(s.message)}>This file is empty.</p>}
      {loaded?.hunks?.length === 0 && !loaded.problem && change?.kind === 'renamed' && <p {...stylex.attrs(s.message)}>Moved without changes.</p>}
      <div {...stylex.attrs(s.host)}>
        <div ref={host} {...stylex.attrs(s.view, paged && s.covered)} />
        {paged && (
          <LazyPage stop={stop} index={index} text={pageText} notes={notes.filter(n => n.side === pageSide)} comment={line => setWriting({ side: pageSide, line })} />
        )}
      </div>
      {hover && (
        <LazyHoverCard
          key={`${hover.spot.doc.version}:${hover.spot.doc.path}:${hover.spot.line}:${hover.spot.start}`}
          {...hover}
          enter={() => (overCard.current = true)}
          leave={() => {
            overCard.current = false
            setHover(null)
          }}
        />
      )}
    </section>
  )
}

/** How this stop's file changed in what's being compared, if it did. */
export function changeAt({ path, version }: Stop): Change | undefined {
  const { from, to } = range.value
  if (from === undefined) return undefined
  if (version === to) return changes.value.get(path)
  return version === from ? [...changes.value.values()].find(c => c.kind !== 'added' && (c.oldPath ?? c.path) === path) : undefined
}

const changeKey = (c: Change | undefined) => (c ? `${c.kind}:${c.oldPath ?? ''}` : '')

function Usages({ name, places, open, close }: { name: string; places: Place[]; open: (p: Place) => void; close: () => void }) {
  const groups = Object.entries(Object.groupBy(places.slice(0, 500), p => p.path)) as [string, Place[]][]
  return (
    <div {...stylex.attrs(s.usages, motion.drop)}>
      <div {...stylex.attrs(s.usagesHead)}>
        <span>
          {name} is used in {places.length} {places.length === 1 ? 'place' : 'places'}
        </span>
        <Button look={s.small} onClick={close}>
          Close
        </Button>
      </div>
      {groups.map(([path, list]) => (
        <div key={path}>
          <div {...stylex.attrs(s.usagePath)}>{path}</div>
          {list.map(p => (
            <button key={p.offset} type="button" onClick={() => open(p)} {...stylex.attrs(s.usage)}>
              <span {...stylex.attrs(s.usageLine)}>{p.line + 1}</span>
              {p.preview}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
}

const s = stylex.create({
  pane: { display: 'flex', flexDirection: 'column', flexGrow: 1, flexBasis: 0, minWidth: 0, borderInlineEndWidth: { default: 1, ':last-child': 0 }, borderInlineEndStyle: 'solid', borderInlineEndColor: color.line },
  head: { display: 'flex', alignItems: 'center', gap: 8, height: 32, flexShrink: 0, paddingInlineStart: 16, paddingInlineEnd: 8, fontSize: 12, color: color.quiet },
  path: { flexGrow: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', direction: 'rtl', textAlign: 'left' },
  small: { height: 24, fontSize: 12 },
  host: { position: 'relative', flexGrow: 1, minHeight: 0 },
  view: { position: 'absolute', inset: 0 },
  covered: { visibility: 'hidden' },
  message: { marginBlock: 8, marginInline: 16, color: color.quiet, fontSize: 13 },
  usages: { maxHeight: '40%', overflowY: 'auto', flexShrink: 0, paddingBottom: 8, borderBlockWidth: 1, borderBlockStyle: 'solid', borderBlockColor: color.line, fontSize: 13 },
  usagesHead: { position: 'sticky', top: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingBlock: 6, paddingInlineStart: 16, paddingInlineEnd: 8, backgroundColor: color.page },
  usagePath: { paddingInline: 16, paddingBlock: 4, fontSize: 12, color: color.quiet },
  usage: {
    display: 'block',
    width: '100%',
    paddingBlock: 3,
    paddingInline: 16,
    borderWidth: 0,
    textAlign: 'start',
    fontFamily: font.mono,
    fontSize: 12,
    whiteSpace: 'nowrap',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    backgroundColor: { default: 'transparent', ':hover': color.hover },
    cursor: 'pointer',
  },
  usageLine: { display: 'inline-block', width: 44, color: color.quiet },
})

import * as stylex from '@stylexjs/stylex'
import { useMemo, useRef, useState } from 'preact/hooks'
import { changes, counts, files, openFile, openPath, range, shownFiles, threads } from '../state.ts'
import { KindsMenu } from './KindsMenu.tsx'
import { Icon, VirtualList } from './parts.tsx'
import { motion } from './motion.ts'
import { color } from './tokens.stylex.ts'

interface Row {
  path: string
  name: string
  depth: number
  dir: boolean
}

/** Turns paths into indented rows, joining folders that only hold one folder. */
function treeRows(paths: string[], isOpen: (dir: string) => boolean): Row[] {
  const children = new Map<string, Set<string>>()
  const files = new Set(paths)
  for (const path of paths) {
    let dir = ''
    for (const part of path.split('/')) {
      const next = dir ? `${dir}/${part}` : part
      if (!children.has(dir)) children.set(dir, new Set())
      children.get(dir)!.add(next)
      dir = next
    }
  }
  const rows: Row[] = []
  const visit = (dir: string, depth: number) => {
    for (let path of children.get(dir) ?? []) {
      const start = dir ? dir.length + 1 : 0
      if (!children.has(path)) {
        rows.push({ path, name: path.slice(start), depth, dir: false })
        continue
      }
      // A comparison can have both: a file that was removed and a folder with its name.
      if (files.has(path)) rows.push({ path, name: path.slice(start), depth, dir: false })
      for (let only = children.get(path)!; only.size === 1; only = children.get(path)!) {
        const [next] = only
        if (!children.has(next) || files.has(next)) break
        path = next
      }
      rows.push({ path, name: path.slice(start), depth, dir: true })
      if (isOpen(path)) visit(path, depth + 1)
    }
  }
  visit('', 0)
  return rows
}

export function FileList() {
  const [filter, setFilter] = useState('')
  const comparing = range.value.from !== undefined
  const ordered = shownFiles.value
  const open = openFile.value
  /** Folders opened or closed so far. The rest are open in a comparison and closed in a whole repo. */
  const folders = useRef(new Map<string, boolean>()).current
  const [toggles, setToggles] = useState(0)
  const lastOpen = useRef<string | null>(null)
  if (lastOpen.current !== open) {
    lastOpen.current = open
    // Opening a file opens the folders it's in. They stay open afterwards, so the list doesn't shift under the pointer.
    for (let at = open?.indexOf('/') ?? -1; at > 0; at = open!.indexOf('/', at + 1)) folders.set(open!.slice(0, at), true)
  }
  const isOpen = (dir: string) => folders.get(dir) ?? comparing
  const rows = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    if (words.length)
      return ordered
        .filter(p => words.every(w => p.toLowerCase().includes(w)))
        .map((path): Row => ({ path, name: path, depth: 0, dir: false }))
    return treeRows(ordered, isOpen)
  }, [ordered, filter, toggles, comparing, open])
  const discussed = useMemo(() => new Set(threads.value.filter(t => !t.resolved).map(t => t.path)), [threads.value])

  const toggle = (dir: string) => {
    folders.set(dir, !isOpen(dir))
    setToggles(toggles + 1)
  }
  return (
    <nav aria-label="Files" {...stylex.attrs(s.side)}>
      <div {...stylex.attrs(s.search)}>
        <input
          type="search"
          placeholder="Find a file"
          aria-label="Find a file"
          value={filter}
          onInput={e => setFilter(e.currentTarget.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && filter && rows[0]) openPath(rows[0].path)
            if (e.key === 'Escape') setFilter('')
          }}
          {...stylex.attrs(s.filter)}
        />
        <KindsMenu />
      </div>
      {!rows.length && <p {...stylex.attrs(s.none)}>{filter ? 'No matching files' : files.value.length ? 'Every file here is hidden' : comparing ? 'No changes' : 'No files'}</p>}
      <VirtualList
        label="Files"
        items={rows}
        row={28}
        keyOf={r => r.path + (r.dir ? '/' : '')}
        active={rows.findIndex(r => r.path === open)}
        listKey={filter ? 'found' : 'all'}
        render={r => {
          const count = counts.value.get(r.path)
          const change = changes.value.get(r.path)
          return (
            <button
              type="button"
              title={change?.oldPath ? `${change.oldPath} → ${r.path}` : r.path}
              aria-expanded={r.dir ? isOpen(r.path) : undefined}
              aria-current={r.path === open ? 'true' : undefined}
              onClick={() => (r.dir ? toggle(r.path) : openPath(r.path))}
              {...stylex.attrs(s.row, motion.tint, s.indent(10 + r.depth * 14 + (r.dir || filter ? 0 : 20)), r.path === open && s.open)}
            >
              {r.dir && (
                <span {...stylex.attrs(s.chevron, motion.turn, !isOpen(r.path) && s.shut)}>
                  <Icon name="down" />
                </span>
              )}
              <span {...stylex.attrs(s.name, change?.kind === 'removed' && s.gone, !!filter && s.fromEnd)}>{filter ? <bdi>{r.name}</bdi> : r.name}</span>
              {discussed.has(r.path) && (
                <span title="Has open comments" {...stylex.attrs(s.quiet)}>
                  <Icon name="comment" />
                </span>
              )}
              {count && (count[0] || count[1]) ? (
                <span {...stylex.attrs(s.count)}>
                  {count[0] > 0 && `+${count[0]}`} {count[1] > 0 && `−${count[1]}`}
                </span>
              ) : change && change.kind !== 'changed' && count ? (
                <span {...stylex.attrs(s.count)}>{change.kind}</span>
              ) : null}
            </button>
          )
        }}
      />
    </nav>
  )
}

const s = stylex.create({
  side: { display: 'flex', flexDirection: 'column', width: 270, flexShrink: 0, borderInlineEndWidth: 1, borderInlineEndStyle: 'solid', borderInlineEndColor: color.line, fontSize: 13 },
  search: { position: 'relative', margin: 8 },
  filter: {
    display: 'block',
    width: '100%',
    height: 30,
    paddingInlineStart: 10,
    paddingInlineEnd: 34,
    borderWidth: 1, borderStyle: 'solid',
    borderRadius: 6,
    backgroundColor: 'transparent',
    outlineStyle: 'none',
    borderColor: { default: color.line, ':focus': color.accent },
  },
  none: { marginInline: 18, marginBlock: 6, color: color.quiet },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    width: '100%',
    height: 28,
    paddingInlineEnd: 12,
    borderWidth: 0,
    textAlign: 'start',
    backgroundColor: { default: 'transparent', ':hover': color.hover },
    cursor: 'pointer',
    outlineOffset: -2,
    outlineWidth: { default: 0, ':focus-visible': 2 }, outlineStyle: 'solid', outlineColor: color.accent,
  },
  indent: (px: number) => ({ paddingInlineStart: px }),
  open: { backgroundColor: { default: color.selected, ':hover': color.selected } },
  chevron: { color: color.quiet, display: 'flex' },
  shut: { rotate: '-90deg' },
  name: { flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  fromEnd: { direction: 'rtl', textAlign: 'left' },
  gone: { textDecorationLine: 'line-through', color: color.quiet },
  quiet: { color: color.quiet, display: 'flex' },
  count: { fontSize: 12, color: color.quiet, fontVariantNumeric: 'tabular-nums', flexShrink: 0 },
})

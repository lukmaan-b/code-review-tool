import * as stylex from '@stylexjs/stylex'
import { useEffect, useMemo, useState } from 'preact/hooks'
import type { Commit } from '../core/contracts.ts'
import { lanes, type LaneRow } from '../git/lanes.ts'
import { fail, repoInfo, revision, type Scope, scope, setScope, source } from '../state.ts'
import { Button, Icon, useDismiss, VirtualList } from './parts.tsx'
import { motion } from './motion.ts'
import { color } from './tokens.stylex.ts'

function label(s: Scope): string[] {
  const { mainBranch } = repoInfo.value!
  if (s.kind === 'repo') return ['Whole repo']
  if (s.kind === 'working') return ['Uncommitted changes']
  if (s.kind === 'branch') return [mainBranch?.name ?? 'start', s.branch.name]
  if (s.from && s.to.parents[0] !== s.from.id) return [s.from.subject, s.to.subject]
  return [s.to.subject]
}

/** The one control that chooses what you're looking at. */
export function ScopeMenu() {
  const [open, setOpen] = useState(false)
  const [branches, setBranches] = useState(false)
  const ref = useDismiss(open, () => setOpen(false))
  const info = repoInfo.value!
  const now = scope.value
  const choose = (next: Scope) => {
    setOpen(false)
    setScope(next)
  }
  const own = info.branches.find(b => b.name === info.branch)
  const others = info.branches.filter(b => b !== info.mainBranch && b.id !== info.mainBranch?.id)
  return (
    <div ref={ref} {...stylex.attrs(s.wrap)}>
      <Button aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(!open)} look={s.trigger}>
        {label(now).map((part, i) => (
          <>
            {i > 0 && <span {...stylex.attrs(s.arrow)}>→</span>}
            <span key={i} title={part} {...stylex.attrs(s.label)}>{part}</span>
          </>
        ))}
        <Icon name="down" />
      </Button>
      {open && (
        <div {...stylex.attrs(s.menu, motion.drop)}>
          {info.head && (
            <Button look={s.row} pressed={now.kind === 'working'} onClick={() => choose({ kind: 'working' })}>
              Uncommitted changes
            </Button>
          )}
          {own && info.mainBranch && own.id !== info.mainBranch.id && (
            <Button look={s.row} pressed={now.kind === 'branch' && now.branch.name === own.name} onClick={() => choose({ kind: 'branch', branch: own })}>
              This branch <span {...stylex.attrs(s.note)}>{info.mainBranch.name} → {own.name}</span>
            </Button>
          )}
          <Button look={s.row} pressed={now.kind === 'repo'} onClick={() => choose({ kind: 'repo' })}>
            Whole repo
          </Button>
          {others.length > 0 && (
            <>
              <Button look={s.row} aria-expanded={branches} onClick={() => setBranches(!branches)}>
                A branch <span {...stylex.attrs(s.note)}>compared with {info.mainBranch?.name ?? 'nothing'}</span>
                <Icon name={branches ? 'down' : 'forward'} />
              </Button>
              {branches && (
                <div {...stylex.attrs(s.branches(Math.min(others.length, 7) * 30))}>
                  <VirtualList
                    label="Branches"
                    items={others}
                    row={30}
                    keyOf={b => b.name}
                    render={b => (
                      <Button look={[s.row, s.branch]} pressed={now.kind === 'branch' && now.branch.name === b.name} onClick={() => choose({ kind: 'branch', branch: b })}>
                        {b.name}
                      </Button>
                    )}
                  />
                </div>
              )}
            </>
          )}
          {info.head && <GitTree />}
        </div>
      )}
    </div>
  )
}

const ROW = 30
const LANE = 14
const MAX_LANES = 9

function GitTree() {
  const [every, setEvery] = useState(false)
  const [limit, setLimit] = useState(1000)
  const [commits, setCommits] = useState<Commit[]>([])
  const now = scope.value
  useEffect(() => {
    let live = true
    source.log(limit, every).then(c => live && setCommits(c), fail)
    return () => {
      live = false
    }
  }, [every, limit, revision.value])
  const rows = useMemo(() => lanes(commits), [commits])
  const width = Math.min(MAX_LANES, Math.max(1, ...rows.slice(0, 200).map(r => Math.max(r.lane, ...r.above.flat(), ...r.below.flat()) + 1)))

  const byId = useMemo(() => new Map(commits.map((c, i) => [c.id, i])), [commits])
  const names = useMemo(() => {
    const m = new Map<string, string[]>()
    for (const b of repoInfo.value!.branches) m.set(b.id, [...(m.get(b.id) ?? []), b.name])
    return m
  }, [repoInfo.value])
  /** Set after one press, until a second one makes a range. */
  const [start, setStart] = useState<Commit | null>(null)
  const to = now.kind === 'commits' ? byId.get(now.to.id) : undefined
  const single = now.kind === 'commits' && now.from?.id === now.to.parents[0]
  const from = now.kind === 'commits' && now.from && !single ? byId.get(now.from.id) : to

  const count = !every && !single && from !== undefined && to !== undefined && from - to

  const pick = (c: Commit) => {
    // The first commit may have left the list since, for example when it stopped showing all branches.
    const first = start && byId.get(start.id)
    if (first == null || start!.id === c.id) {
      setStart(c)
      const parent = commits.find(p => p.id === c.parents[0]) ?? null
      const known = parent ?? (c.parents[0] ? { id: c.parents[0], parents: [], time: 0, author: '', subject: '' } : null)
      return setScope({ kind: 'commits', from: known, to: c })
    }
    setStart(null)
    const [newer, older] = first < byId.get(c.id)! ? [start!, c] : [c, start!]
    setScope({ kind: 'commits', from: older, to: newer })
  }
  return (
    <>
      <div {...stylex.attrs(s.heading)}>
        <span>{start ? 'Pick a second commit to compare' : count ? `${count} commits` : 'Commits'}</span>
        <Button look={s.small} pressed={every} onClick={() => setEvery(!every)}>
          All branches
        </Button>
      </div>
      <div {...stylex.attrs(s.commits)}>
        <VirtualList
          label="Commits"
          items={commits}
          row={ROW}
          keyOf={c => c.id}
          onEnd={() => commits.length === limit && setLimit(limit * 4)}
          render={(c, i) => {
            const end = i === to || i === from
            const inside = !every && to !== undefined && from !== undefined && i >= to && i <= from
            return (
              <button type="button" aria-pressed={end} onClick={() => pick(c)} title={`${c.subject}\n${c.author}, ${new Date(c.time * 1000).toLocaleString()}`} {...stylex.attrs(s.commit, inside && s.inside, end && s.end)}>
                <Lanes row={rows[i]} width={width} end={end} />
                <span {...stylex.attrs(s.subject)}>{c.subject}</span>
                {names.get(c.id)?.slice(0, 2).map(n => (
                  <span key={n} {...stylex.attrs(s.tag)}>{n}</span>
                ))}
                <span {...stylex.attrs(s.note)}>{ago(c.time)}</span>
              </button>
            )
          }}
        />
      </div>
    </>
  )
}

function Lanes({ row, width, end }: { row: LaneRow; width: number; end: boolean }) {
  const x = (lane: number) => 8 + lane * LANE
  const mid = ROW / 2
  const line = (a: number, y1: number, b: number, y2: number) =>
    a === b ? `M${x(a)} ${y1}V${y2}` : `M${x(a)} ${y1}C${x(a)} ${(y1 + y2) / 2} ${x(b)} ${(y1 + y2) / 2} ${x(b)} ${y2}`
  const d = [...row.above.map(([a, b]) => line(a, 0, b, mid)), ...row.below.map(([a, b]) => line(a, mid, b, ROW))].join('')
  return (
    <svg width={width * LANE + 4} height={ROW} aria-hidden="true" {...stylex.attrs(s.lanes)}>
      <path d={d} fill="none" stroke="currentColor" stroke-width="1.3" />
      <circle cx={x(row.lane)} cy={mid} r={end ? 5 : 4} {...stylex.attrs(end ? s.dotEnd : s.dot)} />
    </svg>
  )
}

const units = [[31536000, 'y'], [2592000, 'mo'], [604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'min']] as const
function ago(seconds: number) {
  const passed = Date.now() / 1000 - seconds
  for (const [size, unit] of units) if (passed >= size) return `${Math.floor(passed / size)}${unit}`
  return 'now'
}

const s = stylex.create({
  wrap: { position: 'relative', minWidth: 0 },
  trigger: { fontWeight: 500, maxWidth: '100%' },
  arrow: { color: color.quiet, flexShrink: 0 },
  label: { maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' },
  menu: {
    position: 'absolute',
    top: 34,
    left: 0,
    zIndex: 20,
    width: 'min(600px, calc(100vw - 32px))',
    padding: 6,
    borderWidth: 1, borderStyle: 'solid', borderColor: color.line,
    borderRadius: 12,
    backgroundColor: color.raised,
    boxShadow: '0 8px 28px #00000026',
  },
  row: { width: '100%', height: 32, paddingInline: 10 },
  branch: { height: 30, paddingInlineStart: 24 },
  branches: (height: number) => ({ display: 'flex', flexDirection: 'column', height }),
  note: { marginInlineStart: 'auto', color: color.quiet, fontSize: 12, flexShrink: 0 },
  heading: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    paddingBlock: 6,
    paddingInlineStart: 10,
    borderTopWidth: 1, borderTopStyle: 'solid', borderTopColor: color.line,
    fontSize: 12,
    color: color.quiet,
  },
  small: { height: 24, fontSize: 12 },
  commits: { display: 'flex', flexDirection: 'column', height: 'min(360px, 45vh)' },
  commit: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    width: '100%',
    height: ROW,
    paddingInline: 6,
    borderWidth: 0,
    textAlign: 'start',
    cursor: 'pointer',
    backgroundColor: { default: 'transparent', ':hover': color.hover },
    outlineOffset: -2,
    outlineWidth: { default: 0, ':focus-visible': 2 }, outlineStyle: 'solid', outlineColor: color.accent,
  },
  inside: { backgroundColor: color.hover },
  end: { backgroundColor: { default: color.accentWash, ':hover': color.accentWash } },
  subject: { flexGrow: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  tag: { maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: color.accent },
  lanes: { flexShrink: 0, color: color.quiet, overflow: 'hidden' },
  dot: { fill: color.raised, stroke: color.quiet, strokeWidth: 1.4 },
  dotEnd: { fill: color.accent },
})

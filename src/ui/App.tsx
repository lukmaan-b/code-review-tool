import * as stylex from '@stylexjs/stylex'
import { useEffect, useErrorBoundary, useState } from 'preact/hooks'
import { current, fail, folderName, go, graph, isMarkdown, isPage, languageBusy, languageState, loading, openProject, position, problem, range, repoInfo, showPage, sideBySide, stepChange, trail, changes } from '../state.ts'
import { CommentsMenu } from './Comments.tsx'
import { FileList } from './FileList.tsx'
import { changeAt, Pane } from './Pane.tsx'
import { Button, Icon, later } from './parts.tsx'
import { lastFolder } from './recent.ts'
import { ScopeMenu } from './ScopeMenu.tsx'
import { motion } from './motion.ts'
import { color, font } from './tokens.stylex.ts'

export function App() {
  const [error] = useErrorBoundary(e => console.error(e))
  if (error) return <Stopped error={error} />
  return (
    <div {...stylex.attrs(s.app)}>
      {repoInfo.value && !loading.value ? <Review /> : <Welcome />}
      {problem.value && (
        <div role="alert" {...stylex.attrs(s.problem, motion.rise)}>
          {problem.value}
          <Button onClick={() => (problem.value = '')}>Close</Button>
        </div>
      )}
    </div>
  )
}

/** Shown instead of a blank page when drawing fails. */
function Stopped({ error }: { error: unknown }) {
  return (
    <div role="alert" {...stylex.attrs(s.app)}>
      <main {...stylex.attrs(s.welcome)}>
        Something went wrong: {error instanceof Error ? error.message : String(error)}
        <Button look={s.primary} onClick={() => location.reload()}>
          Reload
        </Button>
      </main>
    </div>
  )
}

async function pick() {
  try {
    openProject({ kind: 'picked', handle: await window.showDirectoryPicker!({ id: 'project' }) })
  } catch (e) {
    fail(e)
  }
}

function Welcome() {
  const [last, setLast] = useState<FileSystemDirectoryHandle | null>(null)
  useEffect(() => void lastFolder().then(setLast), [])
  if (loading.value) return <main {...stylex.attrs(s.welcome)}>Opening…</main>
  if (!window.showDirectoryPicker)
    return <main {...stylex.attrs(s.welcome)}>Opening a folder needs Chrome or Edge.</main>
  const reopen = async () => {
    try {
      if ((await last!.requestPermission({ mode: 'read' })) === 'granted') openProject({ kind: 'picked', handle: last! })
    } catch (e) {
      fail(e)
    }
  }
  return (
    <main {...stylex.attrs(s.welcome)}>
      <Button look={s.primary} onClick={pick}>
        Open a project folder
      </Button>
      {last && (
        <Button look={s.quiet} onClick={reopen}>
          Reopen {last.name}
        </Button>
      )}
    </main>
  )
}

/** The graph is its own download, since many visits never open it. */
const LazyGraph = later(() => import('./Graph.tsx').then(m => m.Graph), fail)

function Review() {
  const at = position.value
  const stops = trail.value
  const stop = current.value
  const change = stop && changeAt(stop)
  const page = !!stop && isPage(stop.path, !!change)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as Element).closest?.('input, textarea')
      if ((e.key === 'j' || e.key === 'k') && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault()
        return stepChange(e.key === 'j' ? 1 : -1)
      }
      // Menus and text boxes use Escape for themselves.
      if (e.key === 'Escape' && !typing && !graph.peek() && !document.querySelector('[aria-haspopup][aria-expanded=true]')) return go(0)
      if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
      e.preventDefault()
      go(position.peek() + (e.key === 'ArrowLeft' ? -1 : 1))
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [])
  return (
    <>
      <header {...stylex.attrs(s.top)}>
        <Button onClick={() => (window.showDirectoryPicker ? pick() : undefined)} title="Open another project" look={s.quiet}>
          {folderName.value}
        </Button>
        <span {...stylex.attrs(s.slash)}>/</span>
        <ScopeMenu />
        <span {...stylex.attrs(s.space)} />
        {(languageState.value === 'loading' || languageBusy.value) && <span {...stylex.attrs(s.status, motion.fade)}>Loading TypeScript…</span>}
        <CommentsMenu />
      </header>
      <div {...stylex.attrs(s.body)}>
        <FileList />
        <main {...stylex.attrs(s.main)}>
          {stop ? (
            <>
              <div {...stylex.attrs(s.bar)}>
                <Button aria-label="Back" title="Back (Alt+←)" disabled={at === 0} onClick={() => go(at - 1)}>
                  <Icon name="back" />
                </Button>
                <Button aria-label="Forward" title="Forward (Alt+→)" disabled={at >= stops.length - 1} onClick={() => go(at + 1)}>
                  <Icon name="forward" />
                </Button>
                <nav aria-label="Trail" {...stylex.attrs(s.trail)}>
                  {stops.map((t, i) => (
                    <span key={i} {...stylex.attrs(s.crumb)}>
                      {i > 0 && <span {...stylex.attrs(s.slash)}>›</span>}
                      <Button look={[s.crumbButton, i === at ? s.here : s.quiet]} aria-current={i === at ? 'true' : undefined} onClick={() => go(i)}>
                        {t.name}
                      </Button>
                    </span>
                  ))}
                </nav>
                {stop && isMarkdown(stop.path) && !graph.value && (
                  <>
                    <Button look={s.small} pressed={page} aria-label="Page" title="Page" onClick={() => showPage(stop.path, !!change, true)}>
                      <Icon name="page" />
                    </Button>
                    <Button look={s.small} pressed={!page} aria-label="Code" title="Code" onClick={() => showPage(stop.path, !!change, false)}>
                      <Icon name="code" />
                    </Button>
                  </>
                )}
                {at === 0 && !page && change && change.kind !== 'added' && change.kind !== 'removed' && !graph.value && (
                  <>
                    <Button look={s.small} pressed={sideBySide.value} onClick={() => (sideBySide.value = true)}>
                      Side by side
                    </Button>
                    <Button look={s.small} pressed={!sideBySide.value} onClick={() => (sideBySide.value = false)}>
                      One column
                    </Button>
                  </>
                )}
                <Button look={s.small} pressed={graph.value} onClick={() => (graph.value = !graph.value)}>
                  <Icon name="graph" /> Graph
                </Button>
              </div>
              {graph.value ? (
                <LazyGraph />
              ) : (
                <div {...stylex.attrs(s.panes)}>
                  {at > 0 && <Pane key={at - 1} stop={stops[at - 1]} index={at - 1} narrow />}
                  <Pane key={at} stop={stop} index={at} narrow={at > 0} />
                </div>
              )}
            </>
          ) : (
            <p {...stylex.attrs(s.welcome)}>{range.value.from !== undefined && !changes.value.size ? 'No changes here' : 'Choose a file'}</p>
          )}
        </main>
      </div>
    </>
  )
}

const s = stylex.create({
  app: { display: 'flex', flexDirection: 'column', height: '100%', fontFamily: font.sans, fontSize: 13, color: color.text, backgroundColor: color.page },
  welcome: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 8, flexGrow: 1, margin: 0, fontSize: 14, color: color.quiet },
  primary: { height: 38, paddingInline: 16, fontSize: 14, color: color.text, borderWidth: 1, borderStyle: 'solid', borderColor: color.strong, borderRadius: 8 },
  quiet: { color: color.quiet },
  top: { display: 'flex', alignItems: 'center', gap: 2, height: 44, flexShrink: 0, paddingInline: 8, borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: color.line },
  slash: { color: color.strong },
  space: { flexGrow: 1 },
  status: { color: color.quiet, fontSize: 12, marginInlineEnd: 8 },
  body: { display: 'flex', flexGrow: 1, minHeight: 0 },
  main: { display: 'flex', flexDirection: 'column', flexGrow: 1, minWidth: 0 },
  bar: { display: 'flex', alignItems: 'center', gap: 2, height: 36, flexShrink: 0, paddingInline: 8, borderBottomWidth: 1, borderBottomStyle: 'solid', borderBottomColor: color.line },
  trail: { display: 'flex', alignItems: 'center', flexGrow: 1, minWidth: 0, overflowX: 'auto', scrollbarWidth: 'none' },
  crumb: { display: 'flex', alignItems: 'center', flexShrink: 0 },
  crumbButton: { height: 24, paddingInline: 6 },
  here: { fontWeight: 500 },
  small: { height: 24, fontSize: 12, flexShrink: 0 },
  panes: { display: 'flex', flexGrow: 1, minHeight: 0 },
  problem: {
    position: 'fixed',
    bottom: 16,
    left: '50%',
    transform: 'translateX(-50%)',
    zIndex: 40,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    maxWidth: 'calc(100vw - 32px)',
    paddingBlock: 6,
    paddingInlineStart: 14,
    paddingInlineEnd: 6,
    borderWidth: 1, borderStyle: 'solid', borderColor: color.strong,
    borderRadius: 8,
    backgroundColor: color.raised,
  },
})

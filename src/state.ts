import { batch, computed, effect, signal } from '@preact/signals'
import { FileCommentStore, locate } from './comments/store.ts'
import type { Branch, Change, CommentStore, Commit, LanguageProvider, NewThread, Place, RepoInfo, Thread, Version } from './core/contracts.ts'
import { connect } from './core/rpc.ts'
import { type Kinds, kindOf, sortIntoKinds } from './files/kinds.ts'
import { type FolderSpec, openFolder } from './folder/folder.ts'
import type { RepoWorker } from './git/repo.worker.ts'
import type { HighlightWorker } from './highlight/highlight.worker.ts'
import type { TypeScriptWorker } from './language/typescript.worker.ts'
import { rememberFolder } from './ui/recent.ts'

/** What the person is looking at. */
export type Scope =
  | { kind: 'working' }
  | { kind: 'repo' }
  | { kind: 'branch'; branch: Branch }
  | { kind: 'commits'; from: Commit | null; to: Commit }

/** One place in the trail that back and forward move along. */
export interface Stop {
  path: string
  version: Version
  /** Null for a file opened as a whole. */
  offset: number | null
  name: string
  /** Remembered so going back lands exactly where you were. */
  scrollTop?: number
  /** The change J and K last moved to. */
  change?: number
  /** For a Markdown page: where it was scrolled to, and the heading a link led to. */
  pageTop?: number
  anchor?: string
}

export const repoInfo = signal<RepoInfo | null>(null)
export const folderName = signal('')
export const scope = signal<Scope>({ kind: 'repo' })
/** The two versions being compared; `from` undefined means nothing is compared. */
export const range = signal<{ from: Version | null | undefined; to: Version }>({ from: undefined, to: 'working' })
export const files = signal<string[]>([])
export const changes = signal<Map<string, Change>>(new Map())
export const counts = signal<Map<string, [added: number, removed: number]>>(new Map())
export const threads = signal<Thread[]>([])
export const trail = signal<Stop[]>([])
export const position = signal(0)
export const graph = signal(false)
export const sideBySide = signal(true)
export const problem = signal('')
export const loading = signal(false)
export const languageState = signal<'off' | 'loading' | 'ready' | 'failed'>('off')
/** Goes up whenever files on disk may have changed. */
export const revision = signal(0)

export const current = computed<Stop | null>(() => trail.value[position.value] ?? null)
export const openFile = computed(() => trail.value[0]?.path ?? null)

/** Every file in the order the list shows them. */
const ordered = computed(() => inTreeOrder(files.value))
/** Kinds are worked out from whatever files there are now. */
export const kinds = signal<Kinds>({ of: new Map(), counts: [] })
let sorting = new AbortController()
effect(() => {
  const paths = files.value
  sorting.abort()
  sorting = new AbortController()
  sortIntoKinds(paths, sorting.signal, k => (kinds.value = k))
})
/** Kinds the person chose not to see in this project. */
export const hiddenKinds = signal<ReadonlySet<string>>(new Set())
/** A file sorted a moment from now is worked out on its own if it's needed sooner. */
const isHidden = (path: string) => hiddenKinds.peek().has(kinds.peek().of.get(path) ?? kindOf(path))
export const shownFiles = computed(() => {
  const { of } = kinds.value
  const hidden = hiddenKinds.value
  return hidden.size ? ordered.value.filter(p => !hidden.has(of.get(p) ?? '')) : ordered.value
})

const hiddenKey = () => `hidden-kinds:${folderName.peek()}`
export function hideKinds(next: ReadonlySet<string>) {
  hiddenKinds.value = next
  try {
    if (next.size) localStorage.setItem(hiddenKey(), JSON.stringify([...next]))
    else localStorage.removeItem(hiddenKey())
  } catch {}
}
function rememberedKinds(): ReadonlySet<string> {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(hiddenKey()) ?? '[]')
    return new Set(Array.isArray(list) ? list.filter(k => typeof k === 'string') : [])
  } catch {
    return new Set()
  }
}

export let source: ReturnType<typeof connect<RepoWorker>>
export let highlighter: ReturnType<typeof connect<HighlightWorker>>
export let language: Pick<LanguageProvider, 'supports'> & ReturnType<typeof connect<TypeScriptWorker>>
let comments: CommentStore
let startLanguage = () => {}
let latest = 0

export function fail(e: unknown) {
  if (e instanceof DOMException && e.name === 'AbortError') return
  problem.value = e instanceof Error ? e.message : String(e)
}

/** Fires when another project is opened, which stops everything this one started. */
let session = new AbortController()

/** Leaves the open project, so nothing of it shows up in the next one. */
function startSession(): AbortSignal {
  session.abort(new DOMException('Another project was opened', 'AbortError'))
  session = new AbortController()
  latest++
  choosing = null
  startLanguage = () => {}
  batch(() => {
    loading.value = true
    problem.value = ''
    repoInfo.value = null
    folderName.value = ''
    scope.value = { kind: 'repo' }
    range.value = { from: undefined, to: 'working' }
    files.value = []
    hiddenKinds.value = new Set()
    changedPage.value = ''
    changes.value = new Map()
    counts.value = new Map()
    threads.value = []
    trail.value = []
    position.value = 0
    graph.value = false
    step.value = null
    target.value = null
    languageState.value = 'off'
  })
  return session.signal
}

/** `at` is a file to start on, as `path` or `path:line`. */
export async function openProject(spec: FolderSpec, at = '') {
  const ended = startSession()
  try {
    const repo = connect<RepoWorker>(new Worker(new URL('./git/repo.worker.ts', import.meta.url), { type: 'module' }), ended)
    source = repo
    highlighter = connect<HighlightWorker>(new Worker(new URL('./highlight/highlight.worker.ts', import.meta.url), { type: 'module' }), ended)
    await repo.open(spec)
    const folder = await openFolder(spec)
    const info = await repo.info()
    if (ended.aborted) return
    folderName.value = folder.name
    hiddenKinds.value = rememberedKinds()
    repoInfo.value = info
    if (info.problem) problem.value = info.problem
    if (spec.kind === 'picked') rememberFolder(spec.handle)

    prepareLanguage(spec, ended)
    // Files can still be read when their history can't.
    const changed = info.head ? repo.changes(info.head, 'working').catch(e => (fail(e), [])) : []
    const [uncommitted, everything] = await Promise.all([changed, repo.files('working')])
    if (ended.aborted) return
    await setScope({ kind: uncommitted.length ? 'working' : 'repo' }, false, { uncommitted, everything })
    if (ended.aborted) return
    if (at) {
      const [, path, line] = /^(.+?)(?::(\d+))?$/.exec(at)!
      // The changes are shown first, and this file may not be one of them.
      if (!files.value.includes(path)) await setScope({ kind: 'repo' }, false, { uncommitted, everything })
      if (ended.aborted) return
      if (files.value.includes(path)) openPath(path, line ? +line - 1 : undefined)
      else fail(new Error(`${path} isn’t part of this project`))
    }
    loading.value = false

    comments = new FileCommentStore(folder, async () => {
      if (spec.kind !== 'picked') return
      if ((await spec.handle.requestPermission({ mode: 'readwrite' })) !== 'granted')
        throw new Error('Comments are saved in the project folder, so the browser needs permission to edit it')
    })
    watchComments(ended)
    watchFiles(spec, ended)
  } catch (e) {
    if (ended.aborted) return
    // Without this the empty project would be shown.
    repoInfo.value = null
    loading.value = false
    fail(e)
  }
}

function watchComments(ended: AbortSignal) {
  let reported = ''
  const loaded = (list: Thread[]) => {
    if (ended.aborted) return
    threads.value = list
    if (reported && problem.peek() === reported) problem.value = ''
    reported = ''
  }
  const failed = (e: unknown) => {
    if (ended.aborted) return
    fail(e)
    reported = problem.peek()
  }
  comments.load().then(loaded, failed)
  const stop = comments.watch(list => {
    loaded(list)
    refresh()
  }, failed)
  ended.addEventListener('abort', stop)
}

/** Starts TypeScript only once the code is on screen, because it is a large download and slow to start. */
function prepareLanguage(spec: FolderSpec, ended: AbortSignal) {
  const supports = (path: string) => /\.[cm]?[jt]sx?$/.test(path)
  startLanguage = () => {
    if (languageState.value !== 'off') return
    languageState.value = 'loading'
    const worker = new Worker(new URL('./language/typescript.worker.ts', import.meta.url), { type: 'module' })
    const typescript = connect<TypeScriptWorker>(worker, ended)
    language = Object.assign(Object.create(typescript), { supports })
    const channel = new MessageChannel()
    source.connect(channel.port1).catch(fail)
    const at = current.peek()
    typescript
      .open(spec, channel.port2)
      // Asking about the open file loads its whole project, so the first click is quick. Others still work if this fails.
      .then(() => (at && supports(at.path) ? typescript.hover({ version: at.version, path: at.path, offset: 0 }).catch(fail) : null))
      .then(() => {
        if (!ended.aborted) languageState.value = 'ready'
      })
      .catch(e => {
        if (ended.aborted) return
        languageState.value = 'failed'
        fail(e)
      })
  }
}
export function codeIsVisible(path: string) {
  if (languageState.peek() === 'off' && /\.[cm]?[jt]sx?$/.test(path)) setTimeout(() => startLanguage(), 200)
}
export const canLink = (path: string) => languageState.value !== 'off' && languageState.value !== 'failed' && language.supports(path)

function watchFiles(spec: FolderSpec, ended: AbortSignal) {
  let timer = 0
  const soon = () => {
    clearTimeout(timer)
    timer = window.setTimeout(refresh, 400)
  }
  addEventListener('focus', soon, { signal: ended })
  ended.addEventListener('abort', () => clearTimeout(timer))
  if (spec.kind === 'picked' && 'FileSystemObserver' in window) {
    const Observer = window.FileSystemObserver as new (cb: () => void) => { observe(h: FileSystemHandle, o: object): Promise<void>; disconnect(): void }
    const observer = new Observer(soon)
    observer.observe(spec.handle, { recursive: true }).catch(() => {})
    ended.addEventListener('abort', () => observer.disconnect())
  }
}

let refreshing = false
/** Set when files change during a refresh, which may have read them already. */
let refreshAgain = false
async function refresh() {
  if (refreshing) {
    refreshAgain = true
    return
  }
  refreshing = true
  refreshAgain = false
  const ended = session.signal
  try {
    const info = await source.info()
    // Someone may be choosing what to look at, and refreshing the old choice would undo that.
    while (choosing) await choosing
    if (ended.aborted) return
    repoInfo.value = info
    // While TypeScript loads it may already have read the old files.
    if (languageState.peek() === 'ready' || languageState.peek() === 'loading') language.invalidate().catch(() => {})
    if (range.peek().to === 'working') await setScope(scope.peek(), true)
    if (!ended.aborted) revision.value++
  } catch (e) {
    fail(e)
  } finally {
    refreshing = false
    if (refreshAgain) refresh()
  }
}

async function rangeOf(s: Scope): Promise<{ from: Version | null | undefined; to: Version }> {
  const { head, mainBranch } = repoInfo.peek()!
  if (s.kind === 'repo') return { from: undefined, to: 'working' }
  if (s.kind === 'working') return { from: head, to: 'working' }
  if (s.kind === 'commits') return { from: s.from?.id ?? null, to: s.to.id }
  // Compare with where the branch started, so later work on main doesn't show up as removed.
  return { from: mainBranch && (await source.base(mainBranch.id, s.branch.id)), to: s.branch.id }
}

/** Set until a choice of what to look at is on screen. */
let choosing: Promise<void> | null = null

/** `keepPlace` is for showing the same scope again. `known` holds results the caller already has. */
export function setScope(next: Scope, keepPlace = false, known?: { uncommitted: Change[]; everything: string[] }): Promise<void> {
  const job = showScope(next, keepPlace, known)
  if (!keepPlace) {
    choosing = job
    job.then(() => {
      if (choosing === job) choosing = null
    })
  }
  return job
}

async function showScope(next: Scope, keepPlace: boolean, known?: { uncommitted: Change[]; everything: string[] }) {
  const turn = ++latest
  try {
    const r = await rangeOf(next)
    if (turn !== latest) return
    const list = r.from === undefined ? [] : (known?.uncommitted ?? (await source.changes(r.from, r.to)))
    const paths = r.from === undefined ? (known?.everything ?? (await source.files(r.to))) : list.map(c => c.path)
    if (turn !== latest) return
    batch(() => {
      scope.value = next
      range.value = r
      changes.value = new Map(list.map(c => [c.path, c]))
      // The same list again, as after most refreshes, needn't be put in order and sorted into kinds again.
      const old = files.peek()
      if (paths.length !== old.length || paths.some((p, i) => p !== old[i])) files.value = paths
      if (!keepPlace) {
        counts.value = new Map()
        const open = trail.peek()[0]?.path
        if (open && paths.includes(open)) openPath(open)
        else {
          trail.value = []
          position.value = 0
          const first = r.from === undefined ? paths.find(p => /^readme\.md$/i.test(p)) : ordered.value.find(p => !isHidden(p))
          if (first) openPath(first)
        }
      }
    })
    countLines(list, r, turn)
  } catch (e) {
    if (turn === latest) fail(e)
  }
}

/** Counts arrive in batches, so a comparison with thousands of files shows its list at once. */
async function countLines(list: Change[], r: { from: Version | null | undefined; to: Version }, turn: number) {
  if (r.from === undefined) return
  const next = new Map<string, [number, number]>()
  for (let i = 0; i < list.length; i += 60) {
    const part = list.slice(i, i + 60)
    const result = await source.count(r.from, r.to, part).catch(() => null)
    if (turn !== latest || !result) return
    part.forEach((c, n) => next.set(c.path, result[n]))
    counts.value = new Map([...counts.peek(), ...next])
  }
}

/** The order the file list shows: folders before files, each by name. */
export function inTreeOrder(paths: string[]) {
  const key = (p: string) => p.split('/').map((part, i, all) => (i < all.length - 1 ? '0' : '1') + part.toLowerCase())
  return paths
    .map(p => [key(p), p] as const)
    .sort(([a], [b]) => {
      const i = a.findIndex((part, n) => part !== b[n])
      return i < 0 ? 0 : a[i] < b[i] ? -1 : 1
    })
    .map(([, p]) => p)
}

export function openPath(path: string, line?: number) {
  batch(() => {
    trail.value = [{ path, version: range.peek().to, offset: null, name: path.slice(path.lastIndexOf('/') + 1) }]
    position.value = 0
    target.value = line === undefined ? null : { path, line }
    graph.value = false
  })
}
/** A move to another change, carried out by the view of the file being reviewed. */
export const step = signal<{ direction: 1 | -1; newFile: boolean } | null>(null)

/** Goes to the next or previous change, returning to the file being reviewed if a definition is open. */
export function stepChange(direction: 1 | -1) {
  if (graph.peek() || range.peek().from === undefined || !trail.peek().length) return
  position.value = 0
  step.value = { direction, newFile: false }
}
/** Carries on into the next or previous changed file that isn't hidden. */
export function stepFile(direction: 1 | -1) {
  const paths = ordered.peek()
  let at = paths.indexOf(trail.peek()[0].path) + direction
  while (paths[at] && isHidden(paths[at])) at += direction
  const next = paths[at]
  step.value = null
  if (!next) return
  openPath(next)
  trail.peek()[0].change = direction > 0 ? -1 : Infinity
  step.value = { direction, newFile: true }
}

/** Set while someone is waiting for TypeScript, such as when it first loads another commit. */
export const languageBusy = signal(false)
let waits = 0
export async function showWait<T>(job: Promise<T>): Promise<T> {
  let counted = false
  const timer = setTimeout(() => {
    counted = true
    waits++
    languageBusy.value = true
  }, 200)
  try {
    return await job
  } finally {
    clearTimeout(timer)
    if (counted) languageBusy.value = --waits > 0
  }
}

export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path)
const PAGES_KEY = 'markdown-as-code'
const stored = (() => {
  try {
    return localStorage.getItem(PAGES_KEY)
  } catch {
    return null
  }
})()
/** Whether unchanged Markdown files open as pages. The last choice is remembered. */
const pages = signal(!stored)
/** A changed file opens on its changes, so it's a page only once asked for. */
const changedPage = signal('')
export const isPage = (path: string, changed: boolean) => isMarkdown(path) && (changed ? changedPage.value === path : pages.value)
export function showPage(path: string, changed: boolean, page: boolean) {
  if (changed) return void (changedPage.value = page ? path : '')
  pages.value = page
  try {
    if (page) localStorage.removeItem(PAGES_KEY)
    else localStorage.setItem(PAGES_KEY, '1')
  } catch {}
}

/** A line to bring into view once its file is shown. */
export const target = signal<{ path: string; line: number } | null>(null)

/** Opens a symbol after stop `from`, dropping whatever was ahead of it. */
export function follow(from: number, place: Place, version: Version) {
  batch(() => {
    const stop: Stop = { path: place.path, version, offset: place.offset, name: place.name }
    trail.value = [...trail.peek().slice(0, from + 1), stop]
    position.value = from + 1
    graph.value = false
  })
}
export function go(to: number) {
  if (to >= 0 && to < trail.peek().length) position.value = to
}

function save(job: Promise<Thread[]>) {
  const ended = session.signal
  return job.then(list => {
    if (!ended.aborted) threads.value = list
  })
}
export const addThread = (t: NewThread) => save(comments.add(t))
export const reply = (id: string, text: string) => save(comments.reply(id, text))
export const resolveThread = (id: string, resolved: boolean) => save(comments.resolve(id, resolved))
export { locate }

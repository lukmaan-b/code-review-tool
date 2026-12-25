import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { Change, RepoInfo } from '../src/core/contracts.ts'
import { asHandle, FakeDir } from './fakeHandle.ts'

type Answers = Record<string, (...args: never[]) => unknown>
const info = (head: string | null = 'h'.repeat(40)): RepoInfo => ({ head, branch: 'main', mainBranch: null, branches: [] })

/** Stands in for the three workers. Each project name has its own answers. */
class FakeWorker {
  static all: FakeWorker[] = []
  static answers: Record<string, Answers> = {}
  static broken = false
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: object) => void) | null = null
  onmessageerror = null
  stopped = false
  kind: string
  project = ''
  calls: string[] = []
  constructor(url: URL) {
    this.kind = /(\w+)\.worker/.exec(url.pathname)![1]
    FakeWorker.all.push(this)
    if (FakeWorker.broken) setTimeout(() => this.onerror?.({}))
  }
  async postMessage({ id, method, args }: { id: number; method: string; args: never[] }) {
    if (FakeWorker.broken || method === undefined) return
    this.calls.push(method)
    if (method === 'open') this.project = (args[0] as { handle: { name: string } }).handle.name
    const own = this.kind === 'repo' ? FakeWorker.answers[this.project]?.[method] : undefined
    await Promise.resolve()
    try {
      const value = await own?.(...args)
      if (!this.stopped) this.onmessage?.({ data: { id, value } })
    } catch (e) {
      if (!this.stopped) this.onmessage?.({ data: { id, error: (e as Error).message } })
    }
  }
  terminate() {
    this.stopped = true
  }
}
const observers = new Set<() => void>()
const page = new EventTarget()
Object.assign(globalThis, {
  window: globalThis,
  document: { visibilityState: 'visible' },
  Worker: FakeWorker,
  addEventListener: page.addEventListener.bind(page),
  FileSystemObserver: class {
    changed: () => void
    constructor(changed: () => void) {
      this.changed = changed
    }
    async observe() {
      observers.add(this.changed)
    }
    disconnect() {
      observers.delete(this.changed)
    }
  },
})
const app = await import('../src/state.ts')

const project = (name: string, answers: Answers = {}, files: Record<string, string> = {}) => {
  FakeWorker.answers[name] = { info: () => info(), files: () => ['a.ts', 'b.ts'], changes: () => [], count: () => [], ...answers }
  return { kind: 'picked' as const, handle: asHandle(new FakeDir(name, files)) }
}
const wait = (ms: number) => new Promise(r => setTimeout(r, ms))
const comment = (path: string) => JSON.stringify({ threads: [{ id: path, path, line: 1, messages: [{ author: 'AI', text: 'x' }] }] })

// Leaves nothing running, so the test process can end.
afterEach(async () => {
  FakeWorker.broken = true
  await app.openProject(project('nothing'))
  FakeWorker.broken = false
  FakeWorker.all = []
})

test('opening another project ends the first one completely', async () => {
  await app.openProject(project('one', {}, { '.review/comments.json': comment('a.ts') }))
  app.openPath('a.ts')
  app.graph.value = true
  app.codeIsVisible('a.ts')
  await wait(250)
  assert.equal(app.languageState.value, 'ready')
  assert.equal(app.threads.value.length, 1)
  assert.deepEqual(FakeWorker.all.map(w => w.kind), ['repo', 'highlight', 'typescript'])
  assert.equal(observers.size, 1)

  const old = [...FakeWorker.all]
  await app.openProject(project('two', { files: () => ['z.md'] }))
  assert.ok(old.every(w => w.stopped))
  assert.equal(observers.size, 1)
  assert.equal(app.folderName.value, 'two')
  assert.equal(app.languageState.value, 'off')
  assert.equal(app.graph.value, false)
  assert.deepEqual([app.trail.value, app.threads.value, app.files.value], [[], [], ['z.md']])

  page.dispatchEvent(new Event('focus'))
  await wait(450)
  assert.equal(FakeWorker.all.find(w => w.kind === 'repo' && !w.stopped)!.calls.filter(c => c === 'info').length, 2)
  app.codeIsVisible('b.ts')
  await wait(250)
  assert.equal(app.languageState.value, 'ready')
  assert.equal(FakeWorker.all.length, 6)
})

test('of two projects opened at once, only the second counts', async () => {
  const slow = app.openProject(project('slow', { info: () => wait(40).then(() => info()), files: () => ['slow.ts'] }))
  await wait(5)
  const quick = app.openProject(project('quick', { files: () => ['quick.ts'] }))
  await Promise.all([slow, quick])
  await wait(60)
  assert.equal(app.folderName.value, 'quick')
  assert.deepEqual(app.files.value, ['quick.ts'])
  assert.deepEqual([app.loading.value, app.problem.value], [false, ''])
  assert.equal(observers.size, 1)
})

test('a worker that can’t start leaves the opening page and a message', async () => {
  await app.openProject(project('one'))
  FakeWorker.broken = true
  await app.openProject(project('two'))
  assert.equal(app.repoInfo.value, null)
  assert.equal(app.loading.value, false)
  assert.match(app.problem.value, /failed to load/)
})

test('files can be read when their history can’t', async () => {
  await app.openProject(project('one', { changes: () => { throw new Error('Couldn’t read the Git history') } }))
  assert.equal(app.scope.value.kind, 'repo')
  assert.deepEqual(app.files.value, ['a.ts', 'b.ts'])
  assert.match(app.problem.value, /history/)
})

test('a change during a refresh is not missed', async () => {
  let now = ['a.ts']
  await app.openProject(project('one', { files: () => { const v = now; return wait(500).then(() => v) } }))
  const [changed] = observers
  changed()
  await wait(500)
  now = ['a.ts', 'new.ts']
  changed()
  await wait(1100)
  assert.deepEqual(app.files.value, ['a.ts', 'new.ts'])
})

test('a refresh doesn’t undo a choice that is still loading', async () => {
  const change: Change = { path: 'c.ts', kind: 'changed' }
  await app.openProject(project('one', { changes: (from: string | null) => (from === null ? wait(700).then(() => [change]) : []) }))
  observers.values().next().value!()
  const to = { id: 'x', parents: [], time: 0, author: '', subject: '' }
  await app.setScope({ kind: 'commits', from: null, to })
  await wait(50)
  assert.equal(app.scope.value.kind, 'commits')
  assert.deepEqual(app.files.value, ['c.ts'])
})

test('names that differ only in case have an order', () => {
  assert.deepEqual(app.inTreeOrder(['README.md', 'readme.md', 'src/b', 'Src/a']), ['Src/a', 'src/b', 'README.md', 'readme.md'])
})

test('hidden kinds leave the list and are skipped between files, in this project only', async () => {
  const kept = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) } })
  const paths = ['a.test.ts', 'b.ts', 'c.stories.ts', 'd.test.ts', 'e.ts']
  const answers = { files: () => paths, changes: () => paths.map((path): Change => ({ path, kind: 'changed' })) }
  await app.openProject(project('one', answers))
  assert.equal(app.openFile.value, 'a.test.ts')
  assert.deepEqual(app.kinds.value.counts, [['TypeScript', 2], ['Tests', 2], ['Storybook', 1]])
  app.hideKinds(new Set(['Tests', 'Storybook']))
  assert.deepEqual(app.shownFiles.value, ['b.ts', 'e.ts'])
  app.openPath('b.ts')
  app.stepFile(1)
  assert.equal(app.openFile.value, 'e.ts')
  app.stepFile(1)
  assert.equal(app.openFile.value, 'e.ts')
  app.stepFile(-1)
  assert.equal(app.openFile.value, 'b.ts')

  await app.openProject(project('two', answers))
  assert.equal(app.shownFiles.value.length, 5)
  await app.openProject(project('one', answers))
  assert.deepEqual(app.shownFiles.value, ['b.ts', 'e.ts'])
  assert.equal(app.openFile.value, 'b.ts')
  app.hideKinds(new Set())
  assert.equal(app.shownFiles.value.length, 5)
  assert.equal(kept.size, 0)
})

test('a project can open on one file and line', async () => {
  const answers = { files: () => ['a.ts', 'src/b.ts'], changes: (): Change[] => [{ path: 'a.ts', kind: 'changed' }] }
  await app.openProject(project('one', answers), 'src/b.ts:12')
  assert.equal(app.openFile.value, 'src/b.ts')
  assert.equal(app.scope.value.kind, 'repo')
  assert.deepEqual(app.target.value, { path: 'src/b.ts', line: 11 })
  await app.openProject(project('one', answers), 'a.ts')
  assert.equal(app.openFile.value, 'a.ts')
  assert.equal(app.scope.value.kind, 'working')
  await app.openProject(project('one', answers), 'gone.ts')
  assert.match(app.problem.value, /gone\.ts isn’t part/)
})

test('Markdown opens as a page unless it changed, and the choice is remembered', () => {
  assert.equal(app.isPage('a.md', false), true)
  assert.equal(app.isPage('a.md', true), false)
  assert.equal(app.isPage('a.ts', false), false)
  app.showPage('a.md', true, true)
  assert.deepEqual([app.isPage('a.md', true), app.isPage('b.md', true)], [true, false])
  app.showPage('a.md', false, false)
  assert.equal(app.isPage('b.md', false), false)
  assert.equal(localStorage.getItem('markdown-as-code'), '1')
  app.showPage('a.md', false, true)
  assert.equal(app.isPage('b.md', false), true)
})

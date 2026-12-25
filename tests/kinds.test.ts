import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Kinds, kindOf, sortIntoKinds } from '../src/files/kinds.ts'

const KINDS: Record<string, string[]> = {
  TypeScript: ['src/Button.tsx', 'a.ts', 'src/stories/page.ts', 'src/latest.ts', 'src/config.ts', 'contest/entry.ts'],
  Storybook: ['src/Button.stories.tsx', 'src/Button.story.js', 'docs/Intro.stories.mdx', '.storybook/main.ts', 'src/__tests__/Button.stories.tsx'],
  Tests: ['a.test.ts', 'a.spec.tsx', 'src/__tests__/help.ts', 'tests/data.json', 'src/__snapshots__/a.snap', 'pkg/run_test.go', 'test_run.py', 'src/OrderTest.java', 'a.bench.ts'],
  'Type declarations': ['src/env.d.ts', 'types/a.d.mts'],
  Config: ['vite.config.ts', 'tsconfig.json', 'tsconfig.build.json', '.gitignore', '.eslintrc.json', '.github/workflows/ci.yml', 'package.json', 'Dockerfile', 'Cargo.toml'],
  Docs: ['README.md', 'LICENSE', 'docs/a.mdx'],
  Generated: ['package-lock.json', 'pnpm-lock.yaml', 'src/api.generated.ts', 'src/__generated__/a.ts', 'lib/jquery.min.js', 'a.js.map', 'tests/yarn.lock'],
  JavaScript: ['a.mjs'],
  YAML: ['data/a.yml'],
  '.zig': ['src/main.zig'],
  Other: ['bin/run'],
}
test('what a file is for comes before its language', () => {
  for (const [kind, paths] of Object.entries(KINDS)) for (const path of paths) assert.equal(kindOf(path), kind, path)
})

const sort = (paths: string[]) => new Promise<Kinds>(done => sortIntoKinds(paths, new AbortController().signal, done))

test('kinds come from the files, languages first', async () => {
  const { of, counts } = await sort(['a.test.ts', 'a.css', 'b.ts', 'c.ts', 'src/stories/Page.stories.ts', 'src/stories/Page.tsx', 'app/stories/page.tsx'])
  assert.deepEqual(counts, [['TypeScript', 3], ['CSS', 1], ['Tests', 1], ['Storybook', 2]])
  // Only a stories folder that holds a story belongs to Storybook.
  assert.equal(of.get('src/stories/Page.tsx'), 'Storybook')
  assert.equal(of.get('app/stories/page.tsx'), 'TypeScript')
})

test('a huge list is sorted in short chunks and can be stopped', async () => {
  const tasks: { job: () => void; priority: string }[] = []
  const postTask = async (job: () => void, { priority }: { priority: string }) => void tasks.push({ job, priority })
  Object.defineProperty(globalThis, 'scheduler', { value: { postTask }, configurable: true })
  try {
    const paths = Array.from({ length: 200_000 }, (_, i) => `packages/p${i % 900}/src/part${i}/File${i}.${i % 5 ? 'tsx' : 'stories.tsx'}`)
    let result: Kinds | undefined
    const stop = new AbortController()
    sortIntoKinds(paths, stop.signal, k => (result = k))
    const times: number[] = []
    let next
    while ((next = tasks.shift())) {
      assert.equal(next.priority, 'user-visible')
      const start = performance.now()
      next.job()
      times.push(performance.now() - start)
    }
    assert.deepEqual(result?.counts, [['TypeScript', 160_000], ['Storybook', 40_000]])
    times.sort((a, b) => a - b)
    assert.ok(times.length > 5 && times[times.length >> 1] < 8, `${times.length} chunks, middle ${times[times.length >> 1]} ms`)

    result = undefined
    sortIntoKinds(paths, stop.signal, k => (result = k))
    stop.abort()
    while ((next = tasks.shift())) next.job()
    assert.equal(result, undefined)
  } finally {
    Reflect.deleteProperty(globalThis, 'scheduler')
  }
})

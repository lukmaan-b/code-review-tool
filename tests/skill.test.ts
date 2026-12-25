import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { FileCommentStore } from '../src/comments/store.ts'
import { nodeFolder } from './nodeFolder.ts'

const dir = mkdtempSync(join(tmpdir(), 'skill-'))
after(() => rmSync(dir, { recursive: true, force: true }))
mkdirSync(join(dir, '.git'))
mkdirSync(join(dir, 'src'))
writeFileSync(join(dir, 'src', 'a.ts'), 'one\n  two\nthree\n')
const file = join(dir, '.review', 'comments.json')
const store = new FileCommentStore(nodeFolder(dir), async () => {})
const script = fileURLToPath(new URL('../cli/review.mjs', import.meta.url))
const run = (args: string[], { cwd = dir, input = '' } = {}) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { cwd, input, encoding: 'utf8' })
  return { status, stdout, stderr }
}

test('the app and the skill read each other’s comments', async () => {
  assert.match(run(['list']).stdout, /Nothing is waiting/)
  assert.equal(run(['add', 'a.ts:2', '-', '--as', 'Claude'], { cwd: join(dir, 'src'), input: 'Say "why"\nand `how`\n' }).status, 0)
  assert.equal(readFileSync(join(dir, '.review', '.gitignore'), 'utf8'), '*\n')
  const [added] = await store.load()
  assert.deepEqual([added.path, added.line, added.lineText, added.side, added.messages[0].author, added.messages[0].text], ['src/a.ts', 2, '  two', 'new', 'Claude', 'Say "why"\nand `how`'])

  const threads = await store.add({ path: 'src/a.ts', line: 3, side: 'new', lineText: 'three', text: 'Rename?' })
  const mine = threads[1].id
  writeFileSync(join(dir, 'src', 'a.ts'), 'zero\none\n  two\nthree\n')
  const list = run(['list']).stdout
  assert.match(list, new RegExp(`^${mine}  src/a.ts:4\n  > three\n  You: Rename\\?`))
  assert.ok(!list.includes(added.id))

  assert.equal(run(['reply', mine, 'Done.', '--link', 'src/a.ts:4']).status, 0)
  assert.match(run(['list']).stdout, /Nothing is waiting/)
  const last = (await store.load())[1].messages.at(-1)
  assert.deepEqual([last?.author, last?.text, last?.link], ['AI', 'Done.', { path: 'src/a.ts', line: 4 }])
})

test('mistakes change nothing', () => {
  const before = readFileSync(file, 'utf8')
  for (const args of [['reply', 'gone', 'x'], ['add', 'src/a.ts:99', 'x'], ['add', '../b.ts:1', 'x'], ['add', 'src/a.ts:1', ''], ['add', 'src/a.ts:1', 'two', 'words'], ['nonsense']]) assert.equal(run(args).status, 1, args.join(' '))
  assert.equal(readFileSync(file, 'utf8'), before)
  writeFileSync(file, '{ "threads": [')
  const broken = run(['add', 'src/a.ts:1', 'x'])
  assert.equal(broken.status, 1)
  assert.match(broken.stderr, /isn't valid JSON/)
  assert.equal(readFileSync(file, 'utf8'), '{ "threads": [')
  assert.ok(existsSync(file) && !readdirSync(join(dir, '.review')).some(n => n.endsWith('.tmp')))
})

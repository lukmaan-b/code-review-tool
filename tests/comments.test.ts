import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { FileCommentStore, locate, parse } from '../src/comments/store.ts'
import type { Folder } from '../src/core/contracts.ts'
import { nodeFolder } from './nodeFolder.ts'

const dir = mkdtempSync(join(tmpdir(), 'comments-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const file = join(dir, '.review', 'comments.json')
const store = new FileCommentStore(nodeFolder(dir), async () => {})

test('comments and replies from both sides are kept', async () => {
  assert.deepEqual(await store.load(), [])
  const [mine] = await store.add({ path: 'a.ts', line: 2, lineText: 'two', text: 'Why?' })
  const data = JSON.parse(readFileSync(file, 'utf8'))
  data.threads[0].messages.push({ author: 'Claude', text: 'Because.' })
  data.threads.push({ id: 'ai', path: 'b.ts', line: 1, messages: [{ author: 'Claude', text: 'Look here.' }] })
  writeFileSync(file, JSON.stringify(data))
  const threads = await store.reply(mine.id, 'Thanks')
  assert.deepEqual(threads[0].messages.map(m => m.text), ['Why?', 'Because.', 'Thanks'])
  assert.equal(threads[1].id, 'ai')
  assert.equal(readFileSync(join(dir, '.review', '.gitignore'), 'utf8'), '*\n')
})

test('a broken file is reported and never overwritten', async () => {
  writeFileSync(file, '{ "threads": [')
  await assert.rejects(store.add({ path: 'a.ts', line: 1, text: 'x' }), /isn’t valid JSON/)
  assert.equal(readFileSync(file, 'utf8'), '{ "threads": [')
  assert.throws(() => parse('{"threads":[{"path":"a"}]}'), /Comment 1/)
})

test('a comment follows its line', () => {
  const t = { id: '1', path: 'a', line: 2, lineText: 'x()', messages: [] }
  assert.deepEqual(locate(t, ['a', 'b', 'c', ' x()']), { line: 3, moved: false })
  assert.deepEqual(locate(t, ['a', 'b']), { line: 1, moved: true })
})

const thread = (more: object) => ({ path: 'a', line: 1, messages: [{ text: 'x' }], ...more })
const parsed = (...threads: object[]) => parse(JSON.stringify({ threads }))

test('odd values from another tool can’t break the page', () => {
  assert.deepEqual(locate(parsed(thread({ lineText: 5 }))[0], ['x']), { line: 0, moved: false })
  assert.equal(new Set(parsed(thread({ id: 'a' }), thread({ id: 'a' }), thread({ id: 'a-1' }), thread({}), thread({})).map(t => t.id)).size, 5)
  for (const text of ['[]', 'null', '1', '{"threads":{}}', '{"threads":[null]}', '{"threads":[{"path":"a","line":1,"messages":[null]}]}'])
    assert.throws(() => parse(text), /comments\.json/, text)
})

/** A folder that holds only the comments, where a test can act between a read and a write. */
function shared(text: string) {
  const state = { text, beforeWrite: () => {} }
  const folder: Folder = {
    name: '',
    list: async () => [],
    file: async path => new File([path.endsWith('.json') ? state.text : '*\n'], path),
    write: async (_, next, expected) => {
      state.beforeWrite()
      if (expected !== undefined && expected !== state.text) return false
      state.text = next
      return true
    },
  }
  return { state, store: new FileCommentStore(folder, async () => {}) }
}

test('a reply the AI saves at the same moment is kept, and so is anything else in the file', async () => {
  const { state, store } = shared(JSON.stringify({ made: 'by AI', threads: [thread({ id: 'a' })] }))
  let times = 0
  state.beforeWrite = () => {
    if (times++) return
    const data = JSON.parse(state.text)
    data.threads[0].messages.push({ author: 'AI', text: 'theirs' })
    state.text = JSON.stringify(data)
  }
  const [t] = await store.reply('a', 'mine')
  assert.deepEqual(t.messages.map(m => m.text), ['x', 'theirs', 'mine'])
  assert.equal(JSON.parse(state.text).made, 'by AI')
  await assert.rejects(store.reply('gone', 'mine'), /no longer/)
  state.beforeWrite = () => (state.text = state.text.trimEnd() + ' '.repeat(++times))
  await assert.rejects(store.resolve('a', true), /keeps changing/)
})

test('a file caught half written is not reported, but one that stays broken is, until it is mended', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  Object.assign(globalThis, { document: { visibilityState: 'visible' } })
  const good = JSON.stringify({ threads: [thread({ id: 'a' })] })
  const { state, store } = shared(good)
  await store.load()
  const events: string[] = []
  const stop = store.watch(list => events.push(`${list.length} shown`), message => events.push(message.slice(0, 30)))
  const poll = async (text: string) => {
    state.text = text
    t.mock.timers.tick(1500)
    for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r))
  }
  await poll('{ "thr')
  await poll(good)
  assert.deepEqual(events, [])
  for (let i = 0; i < 4; i++) await poll('{ "thr')
  assert.deepEqual(events, ['.review/comments.json isn’t va'])
  await poll(good)
  assert.deepEqual(events.slice(1), ['1 shown'])
  await poll(' '.repeat(5_000_001))
  await poll(' '.repeat(5_000_001))
  assert.match(events[2], /comments\.json is to/)
  stop()
  await poll(good)
  assert.equal(events.length, 3)
})

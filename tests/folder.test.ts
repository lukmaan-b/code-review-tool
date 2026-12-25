import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openFolder } from '../src/folder/folder.ts'
import { asHandle, FakeDir, FakeFile } from './fakeHandle.ts'

const open = (dir: FakeDir) => openFolder({ kind: 'picked', handle: asHandle(dir) })

test('names the browser doesn’t allow count as missing', async () => {
  const folder = await open(new FakeDir('p', { 'a.ts': 'a' }))
  for (const path of ['aux:1.ts', '../a.ts', 'odd:folder/a.ts', '']) assert.equal(await folder.file(path), null, path)
  assert.deepEqual(await folder.list('odd:folder'), [])
  assert.equal(await (await folder.file('a.ts'))?.text(), 'a')
})

test('a deleted folder and lost permission are explained, and a folder works again once allowed', async () => {
  const dir = new FakeDir('p', { 'src/a.ts': 'a' })
  const folder = await open(dir)
  dir.error = new DOMException('x', 'NotAllowedError')
  await assert.rejects(folder.file('src/a.ts'), /no longer has permission/)
  dir.error = null
  assert.ok(await folder.file('src/a.ts'))
  dir.error = new DOMException('x', 'NotFoundError')
  await assert.rejects(folder.list(''), /moved or deleted/)
})

test('a file someone else changed meanwhile is not overwritten', async () => {
  const dir = new FakeDir('p')
  const folder = await open(dir)
  assert.equal(await folder.write('.review/c.json', 'one', ''), true)
  const file = (dir.items.get('.review') as FakeDir).items.get('c.json') as FakeFile
  assert.equal(await folder.write('.review/c.json', 'two', 'something else'), false)
  file.beforeClose = () => (file.text = 'theirs')
  assert.equal(await folder.write('.review/c.json', 'two', 'one'), false)
  assert.equal(file.text, 'theirs')
})

test('a served folder asks for a few files at a time, and says when it is gone', async () => {
  const real = globalThis.fetch
  let now = 0
  let most = 0
  let status = 200
  globalThis.fetch = async () => {
    most = Math.max(most, ++now)
    await new Promise(done => setTimeout(done))
    now--
    return new Response(status === 200 ? 'x' : null, { status, headers: { 'x-modified': '5' } })
  }
  try {
    const folder = await openFolder({ kind: 'served', id: 'a', name: 'p' })
    const files = await Promise.all(Array.from({ length: 500 }, (_, i) => folder.file(`${i}.ts`)))
    assert.ok(files.every(f => f?.lastModified === 5))
    assert.equal(most, 32)
    status = 410
    const failed = await Promise.allSettled(Array.from({ length: 100 }, () => folder.file('a.ts')))
    assert.ok(failed.every(f => f.status === 'rejected' && /no longer being served/.test(f.reason.message)))
    status = 404
    assert.equal(await folder.file('a.ts'), null)
  } finally {
    globalThis.fetch = real
  }
})

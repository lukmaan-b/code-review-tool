import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { gzipSync } from 'node:zlib'

const home = mkdtempSync(join(tmpdir(), 'install-'))
process.env.CODE_REVIEW_HOME = home
const { install, placeOf } = await import('../cli/install.ts')

const entry = (name: string, text: string) => {
  const head = Buffer.alloc(512)
  head.write(name)
  head.write(text.length.toString(8).padStart(11, '0'), 124)
  return Buffer.concat([head, Buffer.from(text), Buffer.alloc((512 - (text.length % 512)) % 512)])
}
const archive = gzipSync(Buffer.concat([entry('package/package.json', '{}'), entry('package/lib/a.wasm', 'x'.repeat(700)), entry('package/b', 'b'), Buffer.alloc(1024)]))
let asked = 0
const server = createServer((req, res) => {
  asked++
  res.writeHead(req.url === '/npm/a.tgz' ? 200 : 404).end(archive)
}).listen(0, '127.0.0.1')
await new Promise(done => server.once('listening', done))
process.env.npm_config_registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/npm/`
after(() => {
  server.close()
  rmSync(home, { recursive: true, force: true })
})

const integrity = `sha512-${createHash('sha512').update(archive).digest('base64')}`
const good = { path: '/a.tgz', integrity, file: 'package/lib/a.wasm', size: 700, name: 'a.wasm' }

test('anything but the expected file is refused and leaves nothing behind', async () => {
  await assert.rejects(install({ ...good, integrity: `sha512-${createHash('sha512').update('other').digest('base64')}` }), /isn’t the expected file/)
  await assert.rejects(install({ ...good, integrity: 'sha512-' }), /isn’t the expected file/)
  await assert.rejects(install({ ...good, size: 5 }), /doesn’t have the expected file/)
  await assert.rejects(install({ ...good, file: 'package/none' }), /doesn’t have the expected file/)
  await assert.rejects(install({ ...good, path: '/gone.tgz' }), /answered 404/)
  assert.deepEqual(readdirSync(home), [])
})

test('the file is fetched once', async () => {
  const before = asked
  assert.deepEqual(await Promise.all([install(good), install(good)]), [true, true])
  assert.equal(await install(good), false)
  assert.equal(asked, before + 2)
  assert.equal(readFileSync(placeOf(good), 'utf8'), 'x'.repeat(700))
  assert.deepEqual(readdirSync(home), ['a.wasm'])
})

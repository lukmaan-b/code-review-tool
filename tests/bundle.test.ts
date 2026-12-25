import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const built = fileURLToPath(new URL('../skills/code-review-tool', import.meta.url))
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'bundle-')))
const env = { ...process.env, CODE_REVIEW_HOME: join(dir, 'home'), CODE_REVIEW_PORT: '5390', npm_config_registry: 'http://127.0.0.1:9' }
const close = async () => {
  const state = join(dir, 'home', 'server.json')
  if (!existsSync(state)) return
  const { port, secret } = JSON.parse(readFileSync(state, 'utf8'))
  await fetch(`http://127.0.0.1:${port}/__close`, { method: 'POST', headers: { authorization: `Bearer ${secret}` } }).catch(() => {})
}
after(async () => {
  await close()
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

test('the installed skill works by itself, away from this project', { skip: !existsSync(join(built, 'review.mjs')) && 'needs npm run build:skill' }, async () => {
  const skill = join(dir, 'skill')
  cpSync(built, skill, { recursive: true })
  const project = join(dir, 'project')
  mkdirSync(join(project, '.git'), { recursive: true })
  writeFileSync(join(project, 'a.ts'), 'one\n')
  const run = async (...args: string[]) => (await promisify(execFile)(process.execPath, [join(skill, 'review.mjs'), ...args], { cwd: project, env })).stdout

  assert.match(await run('list'), /Nothing is waiting/)
  assert.match(await run('add', 'a.ts:1', 'Hello'), /Added/)
  // Nothing can be downloaded here, and the app still opens.
  const opened = await run('open', 'a.ts:1', '--no-browser')
  assert.match(opened, /Getting TypeScript/)
  const url = opened.trim().split('\n').at(-1)!
  const page = await (await fetch(url)).text()
  assert.match(page, /Content-Security-Policy/)

  // Once TypeScript is there, the running app can use it.
  const version = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')).packages['node_modules/@typescript/typescript-wasip1-wasm'].version
  cpSync(fileURLToPath(new URL('../node_modules/@typescript/typescript-wasip1-wasm/lib/tsc.wasm', import.meta.url)), join(dir, 'home', `typescript-${version}.wasm`))
  assert.match(await run('install'), /already here/)

  // Every file of the app comes back exactly as it was built.
  const dist = fileURLToPath(new URL('../dist/', import.meta.url))
  if (existsSync(join(dist, 'index.html')) && statSync(join(built, 'review.mjs')).mtimeMs > statSync(join(dist, 'index.html')).mtimeMs) {
    assert.equal(page, readFileSync(join(dist, 'index.html'), 'utf8'))
    for (const name of readdirSync(join(dist, 'assets'))) {
      const sent = await fetch(new URL(`/assets/${name}`, url))
      assert.ok(Buffer.from(await sent.arrayBuffer()).equals(readFileSync(join(dist, 'assets', name))), name)
      if (name.endsWith('.wasm')) assert.equal(sent.headers.get('content-type'), 'application/wasm')
    }
  }
  assert.equal((await fetch(new URL('/assets/nothing.js', url))).status, 404)
  // Updating or removing the skill must work while the app is running.
  renameSync(skill, `${skill}-old`)
  assert.equal((await fetch(url)).status, 200)
})

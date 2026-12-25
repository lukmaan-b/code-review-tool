import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'open-')))
process.env.CODE_REVIEW_HOME = join(dir, 'home')
process.env.CODE_REVIEW_PORT = '5290'
const { close, locate, open } = await import('../cli/open.ts')
after(async () => {
  await close()
  // The server may take a moment to stop.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const root = join(dir, 'my project')
mkdirSync(join(root, '.git'), { recursive: true })
mkdirSync(join(root, 'src'))
writeFileSync(join(root, 'src', 'a & b.ts'), 'one\ntwo\n')
writeFileSync(join(dir, 'secret.txt'), 'secret')
symlinkSync(dir, join(root, 'out'), 'junction')
const built = existsSync(new URL('../dist/index.html', import.meta.url))

/** `fetch` tidies up addresses and sets its own host, so this sends exactly what it's given. */
const send = (url: string, path: string, { method = 'GET', headers = {}, body = '' }: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
  new Promise<{ status: number; text: string; headers: Record<string, unknown> }>((done, failed) => {
    const { hostname, port } = new URL(url)
    const req = request({ hostname, port, path, method, headers }, async res => {
      let text = ''
      for await (const c of res) text += c
      done({ status: res.statusCode!, text, headers: res.headers })
    })
    req.on('error', failed)
    req.end(body)
  })

test('a path leads to its project, file and line', () => {
  assert.deepEqual(locate(join(root, 'src')), { root, at: '' })
  assert.deepEqual(locate(join(root, 'src', 'a & b.ts')), { root, at: 'src/a & b.ts' })
  assert.deepEqual(locate(join(root, 'src', 'a & b.ts') + ':2'), { root, at: 'src/a & b.ts:2' })
  assert.throws(() => locate(join(root, 'gone.ts')), /nothing at/)
})

test('the skill opens the app, and the server gives out only what it should', { skip: !built && 'needs npm run build' }, async () => {
  const script = fileURLToPath(new URL('../cli/review.mjs', import.meta.url))
  const run = spawnSync(process.execPath, [script, 'open', 'src/a & b.ts:2', '--no-browser'], { cwd: root, encoding: 'utf8' })
  assert.equal(run.status, 0, run.stderr)
  const url = run.stdout.trim().split('\n')[1]
  const query = new URL(url).searchParams
  assert.deepEqual([query.get('name'), query.get('at')], ['my project', 'src/a & b.ts:2'])
  assert.equal((await open(root, false)).url.includes(query.get('project')!), true)

  const page = await send(url, '/')
  assert.equal(page.status, 200)
  assert.match(String(page.headers['content-security-policy']), /default-src 'none'.*frame-ancestors 'none'/)

  const folder = `/__folder/${query.get('project')}`
  const file = await send(url, `${folder}/src/a%20%26%20b.ts`)
  assert.equal(file.text, 'one\ntwo\n')
  assert.match(String(file.headers['content-security-policy']), /sandbox/)
  assert.deepEqual(JSON.parse((await send(url, `${folder}/src?list`)).text), [{ name: 'a & b.ts', dir: false }])

  const status = async (path: string, options = {}) => (await send(url, path, options)).status
  assert.equal(await status(`/__folder/${'0'.repeat(32)}/src?list`), 410)
  assert.equal(await status(`${folder}/../secret.txt`), 410)
  for (const path of ['..%2fsecret.txt', '..%5csecret.txt', 'out/secret.txt', encodeURIComponent(join(dir, 'secret.txt'))]) assert.equal(await status(`${folder}/${path}`), 404, path)
  assert.equal(await status('/..%2fpackage.json'), 404)
  assert.equal(await status('/', { headers: { host: 'evil.example' } }), 403)
  assert.equal(await status(`${folder}/src?list`, { headers: { 'sec-fetch-site': 'cross-site' } }), 403)
  assert.equal(await status('/__open', { method: 'POST', body: dir }), 403)
  assert.equal(await status('/__close', { method: 'POST', headers: { authorization: 'Bearer x' } }), 403)

  const put = (path: string, body: string, headers = {}) => status(`${folder}/${path}`, { method: 'PUT', body, headers })
  assert.equal(await put('src/a%20%26%20b.ts', 'x'), 403)
  assert.equal(await put('.git/hooks/pre-commit', 'x'), 403)
  assert.equal(await put('.review/comments.json', 'one', { 'x-modified': '' }), 204)
  assert.equal(await put('.review/comments.json', 'two', { 'x-modified': '' }), 409)
  const seen = String((await send(url, `${folder}/.review/comments.json`)).headers['x-modified'])
  assert.equal(await put('.review/comments.json', 'three', { 'x-modified': seen }), 204)
  assert.equal(readFileSync(join(root, '.review', 'comments.json'), 'utf8'), 'three')
  assert.deepEqual(readdirSync(join(root, '.review')), ['comments.json'])
})

test('a review folder that leads elsewhere is not written to', { skip: !built && 'needs npm run build' }, async () => {
  const other = join(dir, 'other')
  mkdirSync(other)
  symlinkSync(join(dir, 'home'), join(other, '.review'), 'junction')
  const { url } = await open(other, false)
  const sent = await send(url, `/__folder/${new URL(url).searchParams.get('project')}/.review/comments.json`, { method: 'PUT', body: 'x' })
  assert.equal(sent.status, 403)
  assert.equal(existsSync(join(dir, 'home', 'comments.json')), false)
})

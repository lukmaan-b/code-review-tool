// The local server behind `open`: serves the built app, and the folders it has been asked to open, to this computer only.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { basename, extname, join, resolve, sep } from 'node:path'
import { type Assets, openAssets, VERSION } from './assets.ts'
import { HOME } from './install.ts'

export const STATE = join(HOME, 'server.json')
export interface State { port: number; secret: string; version: string }

/** The same port each time, because the browser remembers choices by address. */
const PORT = Number(process.env.CODE_REVIEW_PORT ?? 5262)
const IDLE_MS = 12 * 60 * 60 * 1000
const MAX_BODY = 20_000_000
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json', '.svg': 'image/svg+xml' }
/** Lets the built page load only its own files and talk to nothing else. WebAssembly needs 'wasm-unsafe-eval'. */
export const POLICY = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; connect-src 'self'; worker-src 'self'; img-src data:; base-uri 'none'; form-action 'none'"

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req as AsyncIterable<Buffer>) {
    if ((size += c.length) > MAX_BODY) throw new Error('Too large')
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

const inside = (path: string, root: string) => path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)

/** Answers one request about a folder. `root` must be a real path, without links. */
export async function serveFolder(root: string, names: string[], req: IncomingMessage, res: ServerResponse) {
  const end = (code: number) => void res.writeHead(code).end()
  try {
    // A page in the project must never run as part of the app.
    res.setHeader('content-security-policy', "default-src 'none'; sandbox")
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('cache-control', 'no-store')
    const wanted = resolve(root, names.join('/'))
    if (!inside(wanted, root)) return end(404)
    if (req.method === 'PUT') return end(await save(root, names.join('/'), req))
    if (req.method !== 'GET') return end(405)
    // A link in the project could lead anywhere on the computer.
    const path = await realpath(wanted)
    if (!inside(path, root)) return end(404)
    const s = await stat(path)
    if (req.url!.endsWith('?list')) {
      const all = s.isDirectory() ? await readdir(path, { withFileTypes: true }) : []
      res.setHeader('content-type', 'application/json')
      return void res.end(JSON.stringify(all.map(e => ({ name: e.name, dir: e.isDirectory() }))))
    }
    if (!s.isFile()) return end(404)
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': s.size, 'x-modified': String(s.mtimeMs) })
    createReadStream(path).on('error', () => res.destroy()).pipe(res)
  } catch {
    if (res.headersSent) res.destroy()
    else end(404)
  }
}

/** Saves the comments, which are the only thing the app writes. */
async function save(root: string, name: string, req: IncomingMessage) {
  if (name !== '.review/comments.json' && name !== '.review/.gitignore') return 403
  const text = await body(req)
  const dir = join(root, '.review')
  await mkdir(dir, { recursive: true })
  if ((await realpath(dir)) !== dir) return 403
  const path = join(root, name)
  const draft = `${path}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(draft, text)
  try {
    const expected = req.headers['x-modified']
    const modified = await stat(path).then(s => String(s.mtimeMs), () => '')
    if (expected !== undefined && expected !== modified) return 409
    await rename(draft, path)
    return 204
  } catch {
    // On Windows a file can't be replaced while something is reading it. The app tries again.
    return 409
  } finally {
    await rm(draft, { force: true })
  }
}

function createApp(assets: Assets, secret: string, port: () => number, close: () => void) {
  const projects = new Map<string, string>()
  const allowed = (req: IncomingMessage) => {
    const given = Buffer.from(req.headers.authorization ?? '')
    const wanted = Buffer.from(`Bearer ${secret}`)
    return req.method === 'POST' && given.length === wanted.length && timingSafeEqual(given, wanted)
  }
  return createServer(async (req, res) => {
    const end = (code: number, text = '') => void res.writeHead(code).end(text)
    try {
      // Stops a website from reaching this server through a name that points at this computer.
      if (req.headers.host !== `127.0.0.1:${port()}`) return end(403)
      const [, first, id, ...names] = new URL(req.url!, 'http://localhost').pathname.split('/').map(decodeURIComponent)
      if (first === '__open' || first === '__close') {
        if (!allowed(req)) return end(403)
        if (first === '__close') {
          res.on('finish', close)
          return end(204)
        }
        const root = await realpath((await body(req)).toString())
        const project = createHmac('sha256', secret).update(root).digest('hex').slice(0, 32)
        projects.set(project, root)
        return end(200, JSON.stringify({ project, name: basename(root) || root }))
      }
      if (first === '__folder') {
        const from = req.headers['sec-fetch-site']
        if (from !== undefined && from !== 'same-origin') return end(403)
        const root = projects.get(id)
        // The app takes this to mean the project has to be opened again.
        return root ? await serveFolder(root, names, req, res) : end(410)
      }
      if (req.method !== 'GET') return end(405)
      const path = [first, id, ...names].filter(Boolean).join('/') || 'index.html'
      const file = await assets(path)
      if (!file) return end(404)
      res.writeHead(200, {
        'content-type': TYPES[extname(path)] ?? 'application/octet-stream',
        'content-security-policy': `${POLICY}; frame-ancestors 'none'`,
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': first === 'assets' ? 'max-age=31536000, immutable' : 'no-store',
        'content-length': file.length,
      })
      res.end(file)
    } catch {
      if (res.headersSent) res.destroy()
      else end(404)
    }
  })
}

export function readState(): State | null {
  try {
    return JSON.parse(readFileSync(STATE, 'utf8'))
  } catch {
    return null
  }
}

/** Runs until it's told to stop, or nothing has used it for a long time. */
export function start() {
  // Keeping the secret keeps each project's address, so a tab from before a restart works again once its project is opened.
  const secret = readState()?.secret ?? randomBytes(32).toString('hex')
  let port = PORT
  const server = createApp(openAssets(), secret, () => port, () => process.exit())
  server.on('error', (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EADDRINUSE' || port >= PORT + 10) throw e
    server.listen(++port, '127.0.0.1')
  })
  server.on('listening', () => {
    mkdirSync(HOME, { recursive: true, mode: 0o700 })
    writeFileSync(STATE, JSON.stringify({ port, secret, version: VERSION } satisfies State), { mode: 0o600 })
  })
  const idle = setTimeout(() => process.exit(), IDLE_MS)
  server.on('request', () => idle.refresh())
  server.listen(port, '127.0.0.1')
}

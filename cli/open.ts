// Opens a folder or file in the app, starting the local server if it isn't running.
import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bundled, SELF, typescript, VERSION } from './assets.ts'
import { install } from './install.ts'
import { readState } from './serve.ts'

/** Sends a command to the running server. Null when there isn't one. */
async function ask(command: string, body?: string) {
  const state = readState()
  if (!state) return null
  try {
    const r = await fetch(`http://127.0.0.1:${state.port}/${command}`, { method: 'POST', body, headers: { authorization: `Bearer ${state.secret}` }, signal: AbortSignal.timeout(5000) })
    return r.ok ? { state, text: await r.text() } : null
  } catch {
    return null
  }
}

/** Splits `path:line` and finds the project it's in: the Git repository around it, or else the folder itself. */
export function locate(target: string) {
  let path = resolve(target)
  let line = ''
  const numbered = /^(.+):(\d+)$/.exec(target)
  if (!existsSync(path) && numbered) [path, line] = [resolve(numbered[1]), numbered[2]]
  if (!existsSync(path)) throw new Error(`There is nothing at ${path}`)
  path = realpathSync.native(path)
  const isFile = statSync(path).isFile()
  const folder = isFile ? dirname(path) : path
  let root = folder
  while (!existsSync(join(root, '.git')) && root !== dirname(root)) root = dirname(root)
  if (!existsSync(join(root, '.git'))) root = folder
  const file = isFile ? relative(root, path).replaceAll('\\', '/') : ''
  return { root, at: file && line ? `${file}:${line}` : file }
}

/** Gets what the bundle leaves out. The app from this project already has it. */
export async function setUp() {
  if (!typescript) return false
  return install(typescript, () => console.log('Getting TypeScript from npm, about 14 MB. This happens once.'))
}

export async function open(target = '.', browser = true) {
  if (!bundled && !existsSync(new URL('../dist/index.html', import.meta.url)))
    throw new Error(`The app isn't built yet. Run "npm install" and "npm run build" in ${fileURLToPath(new URL('..', import.meta.url))}`)
  const { root, at } = locate(target)
  // Everything else works without it, and the next `open` tries again.
  await setUp().catch(e => console.error(`${e.message}\nOpening the app without TypeScript navigation.`))
  if (readState() && readState()!.version !== VERSION) await ask('__close')
  let opened = await ask('__open', root)
  if (!opened) {
    // It keeps running after this command, for as long as the app is in use. It runs from the home folder, because
    // Windows won't let anyone move or delete the one a program runs from.
    spawn(process.execPath, [SELF, 'serve'], { cwd: homedir(), detached: true, stdio: 'ignore', windowsHide: true }).unref()
    for (let i = 0; !opened && i < 100; i++) {
      await new Promise(done => setTimeout(done, 50))
      opened = await ask('__open', root)
    }
    if (!opened) throw new Error('The app didn’t start')
  }
  const query = new URLSearchParams(JSON.parse(opened.text))
  if (at) query.set('at', at)
  const url = `http://127.0.0.1:${opened.state.port}/?${query}`
  if (browser) show(url)
  return { root, url }
}

export const close = async () => !!(await ask('__close'))

function show(url: string) {
  const [command, ...args] = process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : [process.platform === 'darwin' ? 'open' : 'xdg-open']
  // Without a browser to start, the printed address still works.
  spawn(command, [...args, url], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

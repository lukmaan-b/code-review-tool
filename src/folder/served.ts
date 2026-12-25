import type { Folder, FolderEntry } from '../core/contracts.ts'

/** Chrome refuses requests when thousands wait at once, as when a whole repo is checked for changes. */
const AT_ONCE = 32
let running = 0
const waiting: (() => void)[] = []
async function inTurn<T>(job: () => Promise<T>): Promise<T> {
  // A finished job hands its turn straight to the next, so the count stays right.
  if (running < AT_ONCE) running++
  else await new Promise<void>(go => waiting.push(go))
  try {
    return await job()
  } finally {
    const next = waiting.shift()
    if (next) next()
    else running--
  }
}

/** A folder served by the local server that `cli/open.ts` starts, or by the development server. */
export class ServedFolder implements Folder {
  readonly name: string
  #id: string
  constructor(id: string, name: string) {
    this.#id = id
    this.name = name
  }
  async #fetch(path: string, init?: RequestInit) {
    const r = await fetch(`/__folder/${this.#id}/${path.split('/').map(encodeURIComponent).join('/')}${init ? '' : '?list'}`, init).catch(() => null)
    if (!r || r.status === 410) throw new Error('This project is no longer being served. Open it again the way you did before.')
    return r
  }
  list(dir: string): Promise<FolderEntry[]> {
    return inTurn(async () => {
      const r = await this.#fetch(dir.replace(/\/$/, ''))
      return r.ok ? r.json() : []
    })
  }
  file(path: string) {
    return inTurn(async () => {
      const r = await this.#fetch(path, {})
      if (!r.ok) return null
      return new File([await r.blob()], path, { lastModified: Number(r.headers.get('x-modified')) })
    })
  }
  async write(path: string, text: string, expected?: string) {
    const headers: Record<string, string> = {}
    if (expected !== undefined) {
      const r = await this.#fetch(path, {})
      if ((r.ok ? await r.text() : '') !== expected) return false
      // The server checks this again at the last moment.
      headers['x-modified'] = r.headers.get('x-modified') ?? ''
    }
    const { ok, status } = await this.#fetch(path, { method: 'PUT', body: text, headers })
    if (!ok && status !== 409) throw new Error('Couldn’t save the file')
    return ok
  }
}

// Where the built app's files come from: `dist` in this project, or the end of the script itself once bundled.
import { readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { type Download, placeOf } from './install.ts'

/** Set by `scripts/build-skill.mjs`: tells one bundle from another. */
declare const BUNDLE: string
declare const TYPESCRIPT: Download & { asset: string }
export const bundled = typeof BUNDLE !== 'undefined'

/** What the bundle leaves out and `install` fetches. This project has it in `dist`. */
export const typescript = bundled ? TYPESCRIPT : null

/** The script that runs the server. */
export const SELF = bundled ? fileURLToPath(import.meta.url) : fileURLToPath(new URL('./review.mjs', import.meta.url))
/** Tells a server from before an update from one after it. */
export const VERSION = bundled ? BUNDLE : String(statSync(new URL('./serve.ts', import.meta.url)).mtimeMs)
/** Comes before the packed files, each on a line of its own as `//name data`. */
const MARK = '\n//' + 'packed-app\n'

export type Assets = (path: string) => Promise<Buffer | null>

export function openAssets(): Assets {
  return bundled ? packed(readFileSync(SELF, 'latin1')) : onDisk(fileURLToPath(new URL('../dist', import.meta.url)))
}

function onDisk(dist: string): Assets {
  return async path => {
    const full = resolve(dist, path)
    return full.startsWith(dist + sep) ? readFile(full).catch(() => null) : null
  }
}

export function packed(script: string): Assets {
  const files = new Map<string, Buffer>()
  for (const line of script.slice(script.indexOf(MARK) + MARK.length).split('\n')) {
    const [, name, data] = /^\/\/(\S+) (\S+)$/.exec(line) ?? []
    if (name) files.set(name, Buffer.from(data, 'base64'))
  }
  // Unpacked when asked for, and not kept, because the browser keeps its own copy.
  return async path => {
    if (path === typescript?.asset) return readFile(placeOf(typescript)).catch(() => null)
    const data = files.get(path)
    return data ? brotliDecompressSync(data) : null
  }
}

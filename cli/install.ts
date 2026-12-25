// Fetches TypeScript for the bundled skill. It's too large to put in the script, and npm already has it.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

export const HOME = process.env.CODE_REVIEW_HOME ?? join(homedir(), '.code-review-tool')

/** One file of an npm package. */
export interface Download {
  /** Path of the package file on an npm registry. */
  path: string
  /** What the package must hash to, from `package-lock.json`. */
  integrity: string
  /** The file to take out of it, and its size. */
  file: string
  size: number
  /** What to keep it as. */
  name: string
}

export const placeOf = (d: Download) => join(HOME, d.name)

/** Fetches the file unless it's already here, and says whether it had to. */
export async function install(d: Download, starting = () => {}): Promise<boolean> {
  const place = placeOf(d)
  if (existsSync(place)) return false
  starting()
  const url = (process.env.npm_config_registry ?? 'https://registry.npmjs.org').replace(/\/$/, '') + d.path
  const failed = (why: string) => new Error(`TypeScript couldn't be downloaded from ${new URL(url).host}: ${why}`)
  let data: Buffer
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(300_000) })
    if (!r.ok) throw new Error(`it answered ${r.status}`)
    data = Buffer.from(await r.arrayBuffer())
  } catch (e) {
    throw failed((((e as Error).cause as Error) ?? e).message)
  }
  const [method, expected] = d.integrity.split(/-(.*)/s)
  const got = createHash(method).update(data).digest()
  const wanted = Buffer.from(expected, 'base64')
  if (got.length !== wanted.length || !timingSafeEqual(got, wanted)) throw failed('it isn’t the expected file, so it was thrown away')
  const file = fromTar(await promisify(gunzip)(data), d.file)
  if (file?.length !== d.size) throw failed('the package doesn’t have the expected file')
  await mkdir(dirname(place), { recursive: true, mode: 0o700 })
  // Put in place whole, so a stopped download never leaves half a file.
  const draft = `${place}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(draft, file)
    await rename(draft, place)
  } catch (e) {
    // Another install may have just finished, and Windows won't replace a file that's in use.
    if (!existsSync(place)) throw e
  } finally {
    await rm(draft, { force: true })
  }
  return true
}

/** Finds one file in a tar archive: 512-byte headers, each followed by a file padded to 512 bytes. */
export function fromTar(tar: Buffer, name: string): Buffer | null {
  for (let at = 0; at + 512 <= tar.length && tar[at]; ) {
    const text = (from: number, length: number) => tar.toString('latin1', at + from, at + from + length).replace(/\0.*$/s, '')
    const size = parseInt(text(124, 12), 8) || 0
    if (text(0, 100) === name) return tar.subarray(at + 512, at + 512 + size)
    at += 512 + Math.ceil(size / 512) * 512
  }
  return null
}

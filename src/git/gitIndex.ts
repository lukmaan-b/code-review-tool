import { toHex } from './reader.ts'

export interface IndexEntry {
  id: string
  size: number
  /** Whole seconds. */
  mtime: number
  /** The part of the time below a second, or 0 when Git didn't record it. */
  milliseconds: number
  /** A symbolic link, which the browser can't tell from the file it leads to. */
  link: boolean
  /** Left out of the folder on purpose by a sparse checkout. */
  skipped: boolean
}

/** Reads the files and links listed in `.git/index`. Returns null if it is damaged or has a layout this doesn't know. */
export function parseIndex(data: Uint8Array): Map<string, IndexEntry> | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const version = data.length > 12 && view.getUint32(0) === 0x44495243 ? view.getUint32(4) : 0
  if (version < 2 || version > 4) return null
  const utf8 = new TextDecoder()
  const files = new Map<string, IndexEntry>()
  let previous = new Uint8Array(0)
  let at = 12
  for (let left = view.getUint32(8); left > 0; left--) {
    const start = at
    if (start + 64 > data.length) return null
    const mode = view.getUint32(at + 24)
    const extended = !!(view.getUint16(at + 60) & 0x4000)
    const skipped = extended && !!(view.getUint16(at + 62) & 0x4000)
    at += extended ? 64 : 62
    let name: Uint8Array
    if (version === 4) {
      let byte = data[at++]
      let strip = byte & 127
      while (byte & 128) {
        byte = data[at++]
        strip = ((strip + 1) << 7) | (byte & 127)
      }
      const end = data.indexOf(0, at)
      const keep = previous.length - strip
      if (end < 0 || keep < 0) return null
      name = new Uint8Array(keep + end - at)
      name.set(previous.subarray(0, keep))
      name.set(data.subarray(at, end), keep)
      at = end + 1
      previous = name as Uint8Array<ArrayBuffer>
    } else {
      const end = data.indexOf(0, at)
      if (end < 0) return null
      name = data.subarray(at, end)
      at = start + ((end - start + 8) & ~7)
    }
    const kind = mode & 0xf000
    if (kind === 0x8000 || kind === 0xa000)
      files.set(utf8.decode(name), {
        id: toHex(data.subarray(start + 40, start + 60)),
        size: view.getUint32(start + 36),
        mtime: view.getUint32(start + 8),
        milliseconds: Math.floor(view.getUint32(start + 12) / 1e6),
        link: kind === 0xa000,
        skipped,
      })
  }
  return files
}

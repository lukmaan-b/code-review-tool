import { closeSync, openSync, readSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Folder } from '../src/core/contracts.ts'
import type { SyncRead } from '../src/git/reader.ts'

const paths = new WeakMap<File, string>()

export function nodeFolder(root: string): Folder {
  return {
    name: root,
    list: dir =>
      readdir(join(root, dir), { withFileTypes: true }).then(
        all => all.map(e => ({ name: e.name, dir: e.isDirectory() })),
        () => [],
      ),
    async file(path) {
      const at = join(root, path)
      const s = await stat(at).catch(() => null)
      if (!s?.isFile()) return null
      const big = path.endsWith('.pack')
      const file = new File(big ? [] : [await readFile(at)], path, { lastModified: s.mtimeMs })
      if (big) Object.defineProperty(file, 'size', { value: s.size })
      paths.set(file, at)
      return file
    },
    async write(path, text, expected) {
      if (expected !== undefined && (await readFile(join(root, path), 'utf8').catch(() => '')) !== expected) return false
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
      return true
    },
  }
}

export function nodeSyncRead(file: File): SyncRead {
  const path = paths.get(file)!
  return (offset, length) => {
    const fd = openSync(path, 'r')
    const out = new Uint8Array(length)
    readSync(fd, out, 0, length, offset)
    closeSync(fd)
    return out
  }
}

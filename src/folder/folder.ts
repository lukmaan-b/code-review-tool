import type { Folder, FolderEntry } from '../core/contracts.ts'

/** Describes a folder in a form that can be sent to a worker. */
export type FolderSpec = { kind: 'picked'; handle: FileSystemDirectoryHandle } | { kind: 'served'; id: string; name: string }

export async function openFolder(spec: FolderSpec): Promise<Folder> {
  if (spec.kind === 'picked') return new PickedFolder(spec.handle)
  // Its own download, since choosing a folder in the browser never needs it.
  const { ServedFolder } = await import('./served.ts')
  return new ServedFolder(spec.id, spec.name)
}

/** A folder the person chose, through the browser's File System Access API. */
class PickedFolder implements Folder {
  readonly name: string
  #dirs = new Map<string, Promise<FileSystemDirectoryHandle | null>>()

  constructor(handle: FileSystemDirectoryHandle) {
    this.name = handle.name
    this.#dirs.set('', Promise.resolve(handle))
  }

  async list(dir: string) {
    const handle = await this.#dir(dir.replace(/\/$/, ''))
    const out: FolderEntry[] = []
    try {
      if (handle) for await (const [name, e] of handle.entries()) out.push({ name, dir: e.kind === 'directory' })
    } catch (e) {
      if (!isMissing(e)) throw plain(e)
      if (!dir) throw new Error('This folder was moved or deleted')
    }
    return out
  }

  async file(path: string) {
    const cut = path.lastIndexOf('/')
    const dir = await this.#dir(path.slice(0, Math.max(cut, 0)))
    try {
      return dir ? await (await dir.getFileHandle(path.slice(cut + 1))).getFile() : null
    } catch (e) {
      if (isMissing(e)) return null
      throw plain(e)
    }
  }

  async write(path: string, text: string, expected?: string) {
    const names = path.split('/')
    const file = names.pop()!
    let dir = (await this.#dir(''))!
    for (const name of names) dir = await dir.getDirectoryHandle(name, { create: true })
    const handle = await dir.getFileHandle(file, { create: true })
    // The browser fills a separate file and swaps it in on close, so the check can wait until the last moment.
    const out = await handle.createWritable()
    try {
      await out.write(text)
      if (expected !== undefined && (await (await handle.getFile()).text()) !== expected) {
        await out.abort()
        return false
      }
      await out.close()
      return true
    } catch (e) {
      await out.abort().catch(() => {})
      throw e
    }
  }

  #dir(path: string): Promise<FileSystemDirectoryHandle | null> {
    let dir = this.#dirs.get(path)
    if (!dir) {
      const cut = path.lastIndexOf('/')
      dir = this.#dir(path.slice(0, Math.max(cut, 0))).then(async parent => {
        try {
          if (parent) return await parent.getDirectoryHandle(path.slice(cut + 1))
        } catch (e) {
          if (!isMissing(e)) {
            this.#dirs.delete(path)
            throw plain(e)
          }
        }
        // It may be created later, so don't remember that it was missing.
        this.#dirs.delete(path)
        return null
      })
      this.#dirs.set(path, dir)
    }
    return dir
  }
}

/** A `TypeError` means the browser doesn't allow the name, such as one with a colon that came from another system. */
function isMissing(e: unknown) {
  return e instanceof TypeError || (e instanceof DOMException && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError'))
}

function plain(e: unknown) {
  const lost = e instanceof DOMException && e.name === 'NotAllowedError'
  return lost ? new Error('The browser no longer has permission to read this folder. Open it again.') : e
}

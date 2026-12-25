/** A folder in memory with the parts of the browser's file system the app uses, including the ways it fails. */
export class FakeDir {
  readonly kind = 'directory'
  readonly name: string
  readonly items = new Map<string, FakeDir | FakeFile>()
  /** Thrown by every read, as when permission is taken away. */
  error: Error | null = null
  permission: PermissionState = 'granted'

  constructor(name: string, files: Record<string, string> = {}) {
    this.name = name
    for (const [path, text] of Object.entries(files)) this.put(path, text)
  }
  put(path: string, text: string) {
    const [first, ...rest] = path.split('/')
    if (!rest.length) return void this.items.set(first, new FakeFile(first, text))
    if (!this.items.has(first)) this.items.set(first, new FakeDir(first))
    ;(this.items.get(first) as FakeDir).put(rest.join('/'), text)
  }
  async *entries() {
    if (this.error) throw this.error
    yield* this.items
  }
  async getDirectoryHandle(name: string, { create = false } = {}) {
    return this.#get(name, 'directory', create && (() => new FakeDir(name))) as FakeDir
  }
  async getFileHandle(name: string, { create = false } = {}) {
    return this.#get(name, 'file', create && (() => new FakeFile(name, ''))) as FakeFile
  }
  async requestPermission() {
    return this.permission
  }
  #get(name: string, kind: string, make: false | (() => FakeDir | FakeFile)) {
    if (this.error) throw this.error
    if (!name || name === '.' || name === '..' || /[/\\:]/.test(name)) throw new TypeError('Name is not allowed')
    let item = this.items.get(name)
    if (!item && make) this.items.set(name, (item = make()))
    if (!item) throw new DOMException('Not found', 'NotFoundError')
    if (item.kind !== kind) throw new DOMException('Not that kind', 'TypeMismatchError')
    return item
  }
}

export class FakeFile {
  readonly kind = 'file'
  readonly name: string
  text: string
  /** Runs once new contents are ready but not yet in place. */
  beforeClose = () => {}
  constructor(name: string, text: string) {
    this.name = name
    this.text = text
  }
  async getFile() {
    return new File([this.text], this.name)
  }
  async createWritable() {
    let next = ''
    return {
      write: async (text: string) => {
        next += text
        this.beforeClose()
      },
      close: async () => void (this.text = next),
      abort: async () => {},
    }
  }
}

export const asHandle = (dir: FakeDir) => dir as unknown as FileSystemDirectoryHandle

import type { Folder, Version } from '../core/contracts.ts'

const CODE = /\.[cm]?[jt]sx?$/
const CONFIG = /(^|\/)(package|[jt]sconfig[^/]*)\.json$/
const TYPES = /(\.d\.[cm]?ts|(^|\/)package\.json)$/
const IMPORT = /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"]([^'"\n]+)['"]/g

const MAX_LIBRARY_FILES = 8000

export interface Files {
  files(version: Version): Promise<string[]>
  readMany(version: Version, paths: string[]): Promise<string[]>
}

/** One version of a project held in memory, because the compiler needs answers without waiting. */
export class ProjectFiles {
  readonly texts = new Map<string, string>()
  readonly dirs = new Map<string, { files: Set<string>; dirs: Set<string> }>([['', { files: new Set(), dirs: new Set() }]])
  /** The project's own code, without libraries. */
  readonly code: string[] = []

  static async load(source: Files, folder: Folder, version: Version, libraries: ProjectFiles | null) {
    const project = new ProjectFiles()
    const paths = await source.files(version)
    for (const p of paths) project.#name(p)
    const wanted = paths.filter(p => CODE.test(p) || CONFIG.test(p))
    const texts = await source.readMany(version, wanted)
    wanted.forEach((p, i) => {
      project.texts.set(p, texts[i])
      if (CODE.test(p)) project.code.push(p)
    })
    // An old version uses the libraries installed now.
    if (libraries) {
      for (const [p, text] of libraries.texts) if (p.includes('node_modules/')) project.#add(p, text)
    } else await project.#loadLibraries(folder)
    return project
  }

  /** What a file imports, as written. */
  imports(path: string) {
    return Array.from((this.texts.get(path) ?? '').matchAll(IMPORT), m => m[1])
  }

  #add(path: string, text: string) {
    this.texts.set(path, text)
    this.#name(path)
  }

  #name(path: string) {
    let dir = ''
    const parts = path.split('/')
    const file = parts.pop()!
    for (const part of parts) {
      this.dirs.get(dir)!.dirs.add(part)
      dir = dir ? `${dir}/${part}` : part
      if (!this.dirs.has(dir)) this.dirs.set(dir, { files: new Set(), dirs: new Set() })
    }
    this.dirs.get(dir)!.files.add(file)
  }

  async #loadLibraries(folder: Folder) {
    const homes = [...this.dirs].filter(([, d]) => d.files.has('package.json')).map(([dir]) => (dir ? dir + '/' : ''))
    if (!homes.includes('')) homes.push('')
    const names = new Set<string>()
    for (const path of this.code)
      for (const name of this.imports(path))
        if (!/^[./#]|^node:/.test(name)) names.add(name.split('/', name[0] === '@' ? 2 : 1).join('/'))

    const seen = new Set<string>()
    let count = 0
    const visit = async (name: string, homes: string[]): Promise<void> => {
      const found = await Promise.all(homes.map(home => this.#library(folder, `${home}node_modules/${name}`, seen)))
      for (const files of found) {
        if (!files) continue
        for (const [path, text] of files) if (count++ < MAX_LIBRARY_FILES) this.#add(path, text)
        const [manifest, text] = files.find(([p]) => p.endsWith(`node_modules/${name}/package.json`)) ?? []
        if (!manifest || !text) continue
        let info: Record<string, Record<string, string> | undefined> = {}
        try {
          info = JSON.parse(text) ?? {}
        } catch {}
        const inner = manifest.slice(0, -'package.json'.length)
        await Promise.all(
          Object.keys({ ...info.dependencies, ...info.peerDependencies }).map(async dep => {
            await visit(dep, [inner, ...homes])
          }),
        )
      }
    }
    const ambient = (await folder.list('node_modules/@types')).map(e => `@types/${e.name}`)
    const typesFor = [...names].map(n => `@types/${n.replace('@', '').replace('/', '__')}`)
    await Promise.all([...names, ...ambient, ...typesFor].map(name => visit(name, homes)))
  }

  /** A package's type files, or null when it isn't there or was already read. */
  async #library(folder: Folder, root: string, seen: Set<string>) {
    if (seen.has(root)) return null
    seen.add(root)
    const manifest = await folder.file(`${root}/package.json`)
    if (!manifest) return null
    const files: [string, string][] = []
    const visit = async (dir: string): Promise<void> => {
      await Promise.all(
        (await folder.list(dir)).map(async e => {
          const path = `${dir}/${e.name}`
          if (e.dir) return e.name === 'node_modules' ? undefined : visit(path)
          if (!TYPES.test(path)) return
          const file = await folder.file(path)
          if (file) files.push([path, (await file.text()).replaceAll('\r\n', '\n')])
        }),
      )
    }
    await visit(root)
    return files
  }
}

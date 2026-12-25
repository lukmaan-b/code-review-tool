import { type Node, type SourceFile, SyntaxKind as K, getTouchingPropertyName } from 'typescript/ast'
import { type FileSystemCallbacks, serverFS } from 'typescript/fs'
import { API, type NodeHandle, type Project, type Snapshot, type Symbol as TsSymbol } from 'typescript/sync'
import { instantiateWasm, WasmTransport } from 'typescript/wasm'
import type { Folder, Hover, LanguageProvider, Neighbours, Opened, Place, Position, Version } from '../core/contracts.ts'
import { openTypes } from './open.ts'
import { type Files, ProjectFiles } from './projectFiles.ts'
import { calledName, enclosing, header, isDeclarationName, isImportOrExport, nameOf } from './syntax.ts'

const ALIAS = 1 << 21
const TYPE_ONLY = (1 << 5) | (1 << 6) | (1 << 8) | (1 << 7) | (1 << 19) // class, interface, enums, type alias
const MODULE = 99
const MAX_NEIGHBOURS = 40

interface Loaded {
  root: string
  files: ProjectFiles
  snapshot?: Snapshot
  opened: Set<string>
  configs: Set<string>
  stale?: boolean
  imports?: Map<string, Set<string>>
}
interface Found {
  loaded: Loaded
  project: Project
  file: SourceFile
  node: Node
  symbol: TsSymbol
}

/** TypeScript and JavaScript, through Microsoft's native compiler built for WebAssembly. */
export class TypeScriptProvider implements LanguageProvider {
  readonly name = 'TypeScript'
  #api: API
  #source: Files
  #folder: Folder
  #versions = new Map<Version, Promise<Loaded>>()
  #roots = new Map<string, ProjectFiles>()

  static async create(module: WebAssembly.Module, source: Files, folder: Folder) {
    return new TypeScriptProvider(await instantiateWasm(module as never), source, folder)
  }

  private constructor(instance: Awaited<ReturnType<typeof instantiateWasm>>, source: Files, folder: Folder) {
    this.#source = source
    this.#folder = folder
    // `/<version>/path` is a project file; anything else is the compiler's own.
    const locate = (path: string) => {
      const [, root, rest = ''] = /^\/([^/]*)\/?(.*)$/.exec(path) ?? []
      const files = this.#roots.get(root)
      return files && { files, rest }
    }
    const fs: FileSystemCallbacks = {
      directoryExists: (p: string) => {
        const at = locate(p)
        return at ? at.files.dirs.has(at.rest) : p === '/' || serverFS.useOS
      },
      fileExists: (p: string) => {
        const at = locate(p)
        if (!at) return serverFS.useOS
        const cut = at.rest.lastIndexOf('/')
        return !!at.files.dirs.get(at.rest.slice(0, Math.max(cut, 0)))?.files.has(at.rest.slice(cut + 1))
      },
      getAccessibleEntries: (p: string) => {
        const at = locate(p)
        if (!at) return serverFS.useOS
        const dir = at.files.dirs.get(at.rest)
        return { files: [...(dir?.files ?? [])], directories: [...(dir?.dirs ?? [])], symlinks: undefined }
      },
      readFile: (p: string) => {
        const at = locate(p)
        return at ? at.files.texts.get(at.rest) : serverFS.useOS
      },
      realpath: serverFS.identity,
      stat: serverFS.fakeStat,
      writeFile: serverFS.noop,
      removeFile: serverFS.noop,
    }
    this.#api = new API({ transport: new WasmTransport({ instance, cwd: '/', useCaseSensitiveFileNames: true, fs }), fs })
  }

  supports(path: string) {
    return /\.[cm]?[jt]sx?$/.test(path)
  }

  invalidate() {
    this.#versions.get('working')?.then(v => (v.stale = true), () => {})
  }

  async hover(at: Position): Promise<Hover | null> {
    const found = await this.#find(at)
    if (!found) return null
    const { project, node, symbol } = found
    const { checker } = project
    const declaration = this.#declaration(symbol, project)
    let signature = ''
    if (symbol.flags & TYPE_ONLY && declaration) signature = header(declaration)
    else {
      const type = checker.getTypeAtPosition(found.file.fileName, node.getStart(found.file)) ?? checker.getTypeOfSymbol(symbol)
      signature = checker.typeToString(type)
    }
    return {
      name: symbol.name,
      signature,
      docs: checker.getDocumentationCommentOfSymbol(symbol),
      definition: declaration ? this.#place(found.loaded, declaration) : null,
    }
  }

  async openTypes(at: Position, count: number): Promise<Opened | null> {
    const found = await this.#find(at)
    if (!found) return null
    const { checker } = found.project
    const declaration = this.#declaration(found.symbol, found.project)
    if (!(found.symbol.flags & TYPE_ONLY) || !declaration) {
      const type = checker.getTypeAtPosition(found.file.fileName, found.node.getStart(found.file)) ?? checker.getTypeOfSymbol(found.symbol)
      return openTypes(checker, type, count)
    }
    const keyword = { [K.InterfaceDeclaration]: 'interface', [K.ClassDeclaration]: 'class', [K.TypeAliasDeclaration]: 'type' }[declaration.kind as number]
    if (!keyword) return null
    return openTypes(checker, checker.getDeclaredTypeOfSymbol(found.symbol), count, {
      start: `${keyword} ${found.symbol.name} ${keyword === 'type' ? '= ' : ''}`,
      shown: !header(declaration).endsWith('…'),
    })
  }

  async definition(at: Position): Promise<Place | null> {
    const found = await this.#find(at)
    const declaration = found && this.#declaration(found.symbol, found.project)
    return declaration ? this.#place(found.loaded, declaration) : null
  }

  async references(at: Position): Promise<Place[]> {
    const found = await this.#find(at)
    if (!found) return []
    const places = this.#usages(found).map(n => this.#place(found.loaded, n))
    return places.sort((a, b) => a.path.localeCompare(b.path) || a.offset - b.offset)
  }

  async neighbours(at: Position): Promise<Neighbours | null> {
    const found = await this.#find(at)
    const declaration = found && this.#declaration(found.symbol, found.project)
    if (!declaration) return null
    const { loaded, project } = found
    const centre = this.#place(loaded, declaration)
    const usedBy = new Map<string, Place>()
    for (const usage of this.#usages(found)) {
      const owner = enclosing(usage)
      const place = owner ? this.#place(loaded, owner) : filePlace(this.#place(loaded, usage).path)
      const key = placeKey(place)
      if (key !== placeKey(centre)) usedBy.set(key, place)
      if (usedBy.size >= MAX_NEIGHBOURS) break
    }

    const uses = new Map<string, Place>()
    const file = declaration.getSourceFile()
    const names: Node[] = []
    const visit = (n: Node): void => {
      const called = calledName(n)
      if (called) names.push(called)
      n.forEachChild(visit)
    }
    visit(declaration)
    const symbols = names.length
      ? project.checker.getSymbolAtPosition(file.fileName, names.map(n => n.getStart(file)))
      : []
    for (const s of new Set(symbols)) {
      const target = s && this.#declaration(this.#unalias(s, project), project)
      if (!target || uses.size >= MAX_NEIGHBOURS) continue
      const place = this.#place(loaded, target)
      const inside = target.getSourceFile() === file && target.pos >= declaration.pos && target.end <= declaration.end
      if (!inside && loaded.files.code.includes(place.path)) uses.set(placeKey(place), place)
    }
    return { centre, usedBy: [...usedBy.values()], uses: [...uses.values()] }
  }

  async fileNeighbours(version: Version, path: string): Promise<Neighbours | null> {
    const loaded = await this.#load(version)
    const program = this.#project(loaded, path)?.program
    if (!program) return null
    if (!loaded.imports) {
      const known = new Set(loaded.files.code)
      loaded.imports = new Map()
      const inProgram = new Set<string>(program.getSourceFileNames())
      for (const from of known) {
        if (!inProgram.has(loaded.root + from)) continue
        const targets = new Set<string>()
        for (const name of new Set(loaded.files.imports(from))) {
          const to = program.getResolvedModule(loaded.root + from, name, MODULE)?.resolvedFileName.slice(loaded.root.length)
          if (to && to !== from && known.has(to)) targets.add(to)
        }
        loaded.imports.set(from, targets)
      }
    }
    const usedBy = [...loaded.imports].filter(([, to]) => to.has(path)).map(([from]) => from)
    const uses = [...(loaded.imports.get(path) ?? [])]
    return {
      centre: filePlace(path),
      usedBy: usedBy.slice(0, MAX_NEIGHBOURS).map(filePlace),
      uses: uses.slice(0, MAX_NEIGHBOURS).map(filePlace),
    }
  }

  async source(version: Version, path: string) {
    const loaded = await this.#load(version)
    const own = loaded.files.texts.get(path)
    if (own !== undefined) return own
    for (const project of loaded.snapshot?.getProjects() ?? []) {
      const file = project.program.getSourceFile(path)
      if (file) return file.text
    }
    return null
  }

  async #find({ version, path, offset }: Position): Promise<Found | null> {
    const loaded = await this.#load(version)
    const outside = !loaded.files.texts.has(path)
    const project = outside ? loaded.snapshot?.getProjects()[0] : this.#project(loaded, path)
    const file = project?.program.getSourceFile(outside ? path : loaded.root + path)
    if (!project || !file) return null
    const node = getTouchingPropertyName(file, offset)
    if (!node || (node.kind !== K.Identifier && node.kind !== K.PrivateIdentifier && node.kind !== K.ThisKeyword)) return null
    const symbol = project.checker.getSymbolAtPosition(file.fileName, node.getStart(file))
    return symbol ? { loaded, project, file, node, symbol: this.#unalias(symbol, project) } : null
  }

  async #load(version: Version): Promise<Loaded> {
    const current = await this.#versions.get(version)?.catch(() => undefined)
    if (current && !current.stale) {
      // Moves it to the end, so the versions dropped below are the ones unused for longest.
      const kept = this.#versions.get(version)!
      this.#versions.delete(version)
      this.#versions.set(version, kept)
      return current
    }
    const loading = (async () => {
      const libraries = version === 'working' ? null : (await this.#load('working')).files
      const files = await ProjectFiles.load(this.#source, this.#folder, version, libraries)
      const root = version === 'working' ? 'working' : version.slice(0, 12)
      this.#roots.set(root, files)
      const loaded: Loaded = { root: `/${root}/`, files, opened: new Set(), configs: new Set() }
      if (current?.snapshot) {
        const open = [...current.opened].filter(p => files.texts.has(p))
        const gone = [...current.opened].filter(p => !files.texts.has(p))
        loaded.snapshot = current.snapshot.update({
          fileNotifications: { invalidateAll: true },
          closeFiles: gone.map(p => loaded.root + p),
        })
        current.snapshot.dispose()
        loaded.opened = new Set(open)
        loaded.configs = new Set([...current.configs].filter(p => files.texts.has(p)))
      }
      return loaded
    })()
    this.#versions.set(version, loading)
    loading.catch(() => this.#versions.delete(version))
    // Each version holds a whole program, so keep only the working one and the two most recent others.
    for (const old of this.#versions.keys()) {
      if (this.#versions.size <= 3) break
      if (old === 'working' || old === version) continue
      const unused = this.#versions.get(old)
      this.#versions.delete(old)
      unused?.then(v => {
        v.snapshot?.dispose()
        this.#roots.delete(v.root.slice(1, -1))
      }, () => {})
    }
    return loading
  }

  #project(loaded: Loaded, path: string) {
    if (!loaded.files.texts.has(path)) return undefined
    const full = loaded.root + path
    if (!loaded.opened.has(path)) {
      const known = loaded.snapshot?.getProjects().some(p => p.program.getSourceFile(full))
      if (!known) {
        // Load the configs above a file in a step of their own first. This build of TypeScript crashes
        // when the first file it looks up in a config isn't covered by that config.
        const configs = configsAbove(loaded.files, path).filter(c => !loaded.configs.has(c))
        if (configs.length) this.#change(loaded, { openProjects: configs.map(c => loaded.root + c) })
        for (const c of configs) loaded.configs.add(c)
        this.#change(loaded, { openFiles: [full] })
        loaded.opened.add(path)
      }
    }
    return loaded.snapshot!.getDefaultProjectForFile(full) ?? loaded.snapshot!.getProjects().find(p => p.program.getSourceFile(full))
  }

  #change(loaded: Loaded, params: { openProjects?: string[]; openFiles?: string[] }) {
    const before = loaded.snapshot
    loaded.snapshot = before ? before.update(params) : this.#api.createSnapshot(params)
    before?.dispose()
  }

  #unalias(symbol: TsSymbol, project: Project) {
    if (!(symbol.flags & ALIAS)) return symbol
    const target = project.checker.getAliasedSymbol(symbol)
    return target.declarations.length ? target : symbol
  }

  /** The declaration worth reading: one with a body when there are overloads. */
  #declaration(symbol: TsSymbol, project: Project): Node | null {
    const resolve = (h: NodeHandle) => h.resolve(project)
    const all = symbol.declarations.slice(0, 20).map(resolve).filter(n => n !== undefined)
    return all.find(n => 'body' in n && n.body) ?? (symbol.valueDeclaration && resolve(symbol.valueDeclaration)) ?? all[0] ?? null
  }

  /** Where a symbol is used, leaving out its declaration and imports. */
  #usages({ loaded, project, file, node }: Found): Node[] {
    const seen = new Set<string>()
    const out: Node[] = []
    for (const entry of project.languageService.getReferencedSymbolsForNode(node, node.getStart(file))) {
      for (const handle of entry.references) {
        const id = `${handle.path}:${handle.index}`
        if (seen.has(id) || !handle.path.startsWith(loaded.root) || handle.path.includes('/node_modules/')) continue
        seen.add(id)
        const ref = handle.resolve(project)
        if (!ref || isImportOrExport(ref) || isDeclarationName(ref)) continue
        out.push(ref)
      }
    }
    return out
  }

  #place(loaded: Loaded, node: Node): Place {
    const file = node.getSourceFile()
    const named = nameOf(node) ?? node
    const offset = named.getStart(file)
    const text = file.text
    const start = text.lastIndexOf('\n', offset - 1) + 1
    const end = text.indexOf('\n', offset)
    let line = 0
    for (let at = text.indexOf('\n'); at >= 0 && at < offset; at = text.indexOf('\n', at + 1)) line++
    const path = file.fileName.startsWith(loaded.root) ? file.fileName.slice(loaded.root.length) : file.fileName
    const name = text.slice(offset, Math.min(named.end, offset + 80))
    return { path, offset, length: named.end - offset, line, name, preview: text.slice(start, end < 0 ? undefined : end).trim().slice(0, 200) }
  }
}

/** Paths of the config files in a file's folder and every folder above it, outermost first. */
function configsAbove(files: ProjectFiles, path: string) {
  const out: string[] = []
  for (let dir = path; dir; ) {
    dir = dir.slice(0, Math.max(dir.lastIndexOf('/'), 0))
    const names = files.dirs.get(dir)?.files
    const name = ['tsconfig.json', 'jsconfig.json'].find(n => names?.has(n))
    if (name) out.unshift(dir ? `${dir}/${name}` : name)
  }
  return out
}

const placeKey = (p: Place) => `${p.path}:${p.offset}`

function filePlace(path: string): Place {
  return { path, offset: 0, length: 0, line: 0, name: path.slice(path.lastIndexOf('/') + 1), preview: '' }
}

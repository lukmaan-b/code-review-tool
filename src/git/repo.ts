import type { Branch, Change, CodeSource, Commit, FileDiff, FileText, Folder, Hunk, RepoInfo, Version } from '../core/contracts.ts'
import { type IndexEntry, parseIndex } from './gitIndex.ts'
import { GitReader, type SyncRead, toHex, TooLarge, ZERO } from './reader.ts'
import { walk } from './walk.ts'

const MAX_FILE = 20 * 1024 * 1024
const EMPTY: FileText = { text: '' }
/** Stands for contents too large to show. */
const BIG = new Uint8Array(0)
/** The id of a file on disk that is known to differ but wasn't read. */
const UNKNOWN = 'unknown'

/** A local folder, with its Git history when it has one. */
export class LocalRepo implements CodeSource {
  #folder: Folder
  #wasm: WebAssembly.Module
  #git: GitReader
  #syncRead: (file: File) => SyncRead
  #info?: Promise<RepoInfo>
  #trees = new Map<string, Promise<Map<string, string>>>()

  constructor(folder: Folder, wasm: WebAssembly.Module, syncRead: (file: File) => SyncRead) {
    this.#folder = folder
    this.#syncRead = syncRead
    this.#wasm = wasm
    this.#git = this.#newReader()
  }

  #newReader(): GitReader {
    const git = new GitReader(this.#wasm, async id => {
      const file = await this.#folder.file(`.git/objects/${id.slice(0, 2)}/${id.slice(2)}`)
      if (file) return bytes(file)
      // Git may have moved it into a pack since we last looked.
      await this.#loadPacks(git)
      return null
    })
    return git
  }

  /** Asks the Git reader, once more with a new one if a pack was replaced meanwhile, as `git gc` does, or it crashed. */
  async #ask<T>(question: (git: GitReader) => T | Promise<T>): Promise<T> {
    const git = this.#git
    try {
      return await question(git)
    } catch (e) {
      if (!git.broken) throw e
      if (this.#git === git) this.#git = this.#newReader()
      const next = this.#git
      await this.#loadPacks(next)
      return question(next)
    }
  }

  #packing: Promise<void> = Promise.resolve()
  /** One at a time, so whoever waits for this can use every pack there was when they asked. */
  #loadPacks(git = this.#git) {
    const job = this.#packing.then(() => this.#readPacks(git))
    this.#packing = job.catch(() => {})
    return job
  }

  async #readPacks(git: GitReader) {
    const names = (await this.#folder.list('.git/objects/pack')).map(e => e.name)
    const fresh = names.filter(n => n.endsWith('.idx') && !git.packs.has(n))
    for (const name of fresh) {
      const [idx, pack] = await Promise.all(
        [name, name.replace(/idx$/, 'pack')].map(n => this.#folder.file(`.git/objects/pack/${n}`)),
      )
      const data = idx && pack && (await bytes(idx).catch(() => null))
      if (!data) continue
      git.packs.add(name)
      try {
        git.addPack(data, pack.size, this.#syncRead(pack))
      } catch (e) {
        // The other packs and the files on disk still work without a damaged one.
        console.error(`Skipped ${name}`, e)
      }
    }
  }

  /** Reads branches again each time, so new commits show up. */
  info() {
    return (this.#info = this.#readInfo())
  }

  async #readInfo(): Promise<RepoInfo> {
    const none: RepoInfo = { head: null, branch: null, mainBranch: null, branches: [] }
    const headText = await this.#text('.git/HEAD')
    if (!headText) {
      // Tells a folder without Git from one that was deleted, which can't be listed.
      await this.#folder.list('')
      const link = await this.#text('.git')
      return link ? { ...none, problem: 'Git worktrees keep their history outside this folder, so only the files can be shown.' } : none
    }
    if (/objectformat\s*=\s*sha256|refstorage\s*=\s*reftable/i.test((await this.#text('.git/config')) ?? ''))
      return { ...none, problem: 'This Git storage format isn’t supported yet, so only the files can be shown.' }
    await this.#loadPacks()

    const refs = new Map<string, string>()
    for (const line of ((await this.#text('.git/packed-refs')) ?? '').split('\n')) {
      const m = /^([0-9a-f]{40}) (refs\/(?:heads|remotes)\/\S+)/.exec(line)
      if (m) refs.set(m[2], m[1])
    }
    const visit = async (dir: string): Promise<void> => {
      await Promise.all(
        (await this.#folder.list('.git/' + dir)).map(async e => {
          const path = `${dir}/${e.name}`
          if (e.dir) return visit(path)
          const id = (await this.#text('.git/' + path))?.trim()
          if (id && /^[0-9a-f]{40}$/.test(id)) refs.set(path, id)
        }),
      )
    }
    await Promise.all([visit('refs/heads'), visit('refs/remotes')])

    const boundary = (await this.#text('.git/shallow'))?.match(/^[0-9a-f]{40}$/gm)
    this.#shallow = new Set(boundary)

    const current = /^ref:\s*(\S+)/.exec(headText)?.[1]
    const head = current ? (refs.get(current) ?? null) : (/^[0-9a-f]{40}$/.exec(headText.trim())?.[0] ?? null)
    const branches = [...refs]
      .filter(([name]) => !name.endsWith('/HEAD'))
      .map(([name, id]): Branch => ({ name: name.replace(/^refs\/(heads|remotes)\//, ''), id }))
      .sort((a, b) => a.name.localeCompare(b.name))
    const main = ['main', 'master', 'origin/main', 'origin/master'].map(n => branches.find(b => b.name === n)).find(Boolean)
    return { head, branch: current?.replace('refs/heads/', '') ?? null, mainBranch: main ?? null, branches }
  }

  /** The oldest commits of a shallow clone, whose parents weren't downloaded. */
  #shallow = new Set<string>()
  /** Folders with a Git history of their own. */
  #nested: string[] = []

  /** Requests made while the disk is being listed share that listing. */
  #listing: Promise<string[]> | null = null

  files(version: Version) {
    if (version !== 'working') return this.#files(version)
    return (this.#listing ??= this.#files(version).finally(() => (this.#listing = null)))
  }

  async #files(version: Version) {
    if (version !== 'working') return [...(await this.#tree(version)).keys()]
    const { files: found, nested } = await walk(this.#folder)
    this.#nested = nested
    const known = new Set(found)
    // Tracked files stay visible even when an ignore rule matches them.
    const { entries } = await this.#index()
    const tracked = [...entries].flatMap(([p, e]) => (known.has(p) || p.startsWith('.review/') || e.link || e.skipped ? [] : [p]))
    const extra = await Promise.all(tracked.map(async p => ((await this.#folder.file(p)) ? p : null)))
    const all = [...found, ...extra.filter(p => p !== null)]
    return extra.length ? all.sort() : all
  }

  async read(version: Version, path: string): Promise<FileText> {
    const data = await this.#bytes(version, path)
    return data ? decode(data) : { text: '', problem: 'This file doesn’t exist here.' }
  }

  async bytes(version: Version, path: string) {
    const data = await this.#bytes(version, path)
    return data?.length ? new Uint8Array(data) : null
  }

  readMany(version: Version, paths: string[]) {
    const text = (p: string) => this.read(version, p).then(f => f.text, () => '')
    return Promise.all(paths.map(text))
  }

  async log(limit: number, everyBranch: boolean): Promise<Commit[]> {
    const info = await (this.#info ?? this.info())
    if (!info.head) return []
    const tips = everyBranch ? info.branches.map(b => b.id) : info.mainBranch ? [info.mainBranch.id] : []
    const commits = await this.#ask(git => git.log([...new Set([info.head!, ...tips])], limit))
    // As in Git, the oldest commits of a shallow clone count as having no parents.
    for (const c of commits) if (this.#shallow.has(c.id)) c.parents = []
    return commits
  }

  base(a: Version, b: Version) {
    return this.#ask(git => git.mergeBase(a, b))
  }

  async changes(from: Version | null, to: Version): Promise<Change[]> {
    const different = to === 'working' ? await this.#working(from) : await this.#ask(git => git.compare(from ?? ZERO, to))
    // A file that vanished and reappeared elsewhere unchanged was moved.
    const gone = new Map<string, string>()
    for (const d of different) if (d.to === ZERO) gone.set(d.from, d.path)
    const moved = new Set<string>()
    const changes: Change[] = []
    for (const d of different) {
      const oldPath = d.from === ZERO ? gone.get(d.to) : undefined
      if (oldPath && !moved.has(oldPath)) {
        moved.add(oldPath)
        changes.push({ path: d.path, oldPath, kind: 'renamed' })
      } else if (d.from === ZERO) changes.push({ path: d.path, kind: 'added' })
      else changes.push({ path: d.path, kind: d.to === ZERO ? 'removed' : 'changed' })
    }
    return changes.filter(c => c.kind !== 'removed' || !moved.has(c.path))
  }

  /** Files on disk that differ from a commit. Unchanged files are recognised by size and time, as Git does. */
  async #working(from: Version | null) {
    const [paths, { entries: index, saved }, tree] = await Promise.all([
      this.files('working'),
      this.#index(),
      from ? this.#tree(from) : new Map<string, string>(),
    ])
    const out: { path: string; from: string; to: string }[] = []
    await Promise.all(
      paths.map(async path => {
        const entry = index.get(path)
        const before = tree.get(path) ?? ZERO
        // Git doesn't look inside a repo that is within this one either.
        if (entry?.link || (!entry && before === ZERO && this.#nested.some(n => path.startsWith(n)))) return
        const file = await this.#folder.file(path)
        if (!file) return
        const clean = entry && entry.size === file.size && sameTime(entry, file, saved)
        if (clean && entry.id === before) return
        const id = clean ? entry.id : await this.#idOnDisk(path, file, before, entry)
        if (id !== before) out.push({ path, from: before, to: id })
      }),
    )
    const present = new Set(paths)
    for (const [path, id] of tree) {
      if (present.has(path) || path.startsWith('.review/')) continue
      const entry = index.get(path)
      if (entry?.link || entry?.skipped) continue
      // Links and other special files can't be compared through the browser.
      if (index.size && !index.has(path) && (await this.#folder.file(path))) continue
      out.push({ path, from: id, to: ZERO })
    }
    return out.sort((a, b) => (a.path < b.path ? -1 : 1))
  }

  /** The id Git would give a file: `before` if only line endings differ, or `UNKNOWN` if it can't be worked out. */
  async #idOnDisk(path: string, file: File, before: string, entry?: IndexEntry) {
    // Reading a huge file is only worth it if it might turn out to be unchanged.
    if (file.size > MAX_FILE && (before === ZERO || entry?.size !== file.size)) return UNKNOWN
    const data = await this.#disk(path, Infinity).catch(() => null)
    if (!data) return UNKNOWN
    const id = await blobId(data)
    if (id === before || before === ZERO) return id
    const unix = withoutCarriageReturns(data)
    return unix && (await blobId(unix)) === before ? before : id
  }

  async diff(from: Version | null, to: Version, change: Change): Promise<FileDiff> {
    const [a, b] = await this.#sides(from, to, change)
    const before = decode(a)
    const after = decode(b)
    const flat = before.problem || after.problem ? [] : await this.#lines(a, b)
    const hunks: Hunk[] = []
    for (let i = 0; i < flat.length; i += 4) hunks.push([flat[i], flat[i + 1], flat[i + 2], flat[i + 3]])
    return { before, after, hunks }
  }

  count(from: Version | null, to: Version, changes: Change[]) {
    return Promise.all(
      changes.map(async (change): Promise<[number, number]> => {
        // One unreadable file shouldn't leave all the others without counts.
        const [a, b] = await this.#sides(from, to, change).catch(() => [BIG, BIG])
        if (problemOf(a) || problemOf(b)) return [0, 0]
        const flat = await this.#lines(a, b)
        let added = 0
        let removed = 0
        for (let i = 0; i < flat.length; i += 4) {
          removed += flat[i + 1]
          added += flat[i + 3]
        }
        return [added, removed]
      }),
    )
  }

  #lines(a: Uint8Array | null, b: Uint8Array | null) {
    return this.#ask(git => git.diffLines(a ?? new Uint8Array(), b ?? new Uint8Array()))
  }

  #sides(from: Version | null, to: Version, change: Change) {
    return Promise.all([
      from && change.kind !== 'added' ? this.#bytes(from, change.oldPath ?? change.path) : null,
      change.kind !== 'removed' ? this.#bytes(to, change.path) : null,
    ])
  }

  async #bytes(version: Version, path: string): Promise<Uint8Array | null> {
    if (version === 'working') return this.#disk(path, MAX_FILE)
    const id = (await this.#tree(version)).get(path)
    if (!id) return null
    return this.#ask(git => git.blob(id)).catch(e => {
      if (e instanceof TooLarge) return BIG
      throw e
    })
  }

  async #disk(path: string, limit: number) {
    for (let attempt = 1; ; attempt++) {
      const file = await this.#folder.file(path)
      if (!file) return null
      if (file.size > limit) return BIG
      try {
        return await bytes(file)
      } catch {
        // The browser refuses to read a file that was written to since it was opened, so open it again.
        if (attempt === 3) throw new Error(`${path} can’t be read at the moment`)
      }
    }
  }

  #tree(commit: string) {
    let tree = this.#trees.get(commit)
    if (!tree) {
      tree = this.#ask(git => git.compare(ZERO, commit)).then(all => new Map(all.map(f => [f.path, f.to])))
      tree.catch(() => this.#trees.delete(commit))
      if (this.#trees.size >= 6) this.#trees.delete(this.#trees.keys().next().value!)
      this.#trees.set(commit, tree)
    }
    return tree
  }

  /** Without an index, files are recognised by their contents instead. */
  async #index(): Promise<{ entries: Map<string, IndexEntry>; saved: number }> {
    const saved = Math.floor(((await this.#folder.file('.git/index'))?.lastModified ?? 0) / 1000)
    const data = await this.#disk('.git/index', Infinity)
    return { entries: (data && parseIndex(data)) ?? new Map(), saved }
  }

  async #text(path: string) {
    return (await this.#folder.file(path))?.text()
  }
}

async function bytes(file: File) {
  return new Uint8Array(await file.arrayBuffer())
}

/**
 * Whether a file still has the time Git recorded. A file changed in the second Git saved its index can keep the same
 * whole second, so then the milliseconds must match too.
 */
function sameTime(entry: IndexEntry, file: File, saved: number) {
  if (entry.mtime !== Math.floor(file.lastModified / 1000)) return false
  return entry.mtime < saved || (entry.milliseconds > 0 && Math.abs(entry.milliseconds - (file.lastModified % 1000)) <= 1)
}

function problemOf(data: Uint8Array | null) {
  if (data === BIG || (data && data.length > MAX_FILE)) return 'This file is too large to show.'
  return data?.subarray(0, 8000).includes(0) ? 'This isn’t a text file.' : undefined
}

function decode(data: Uint8Array | null): FileText {
  if (!data) return EMPTY
  const problem = problemOf(data)
  if (problem) return { text: '', problem }
  return { text: new TextDecoder().decode(data).replaceAll('\r\n', '\n') }
}

async function blobId(data: Uint8Array) {
  const head = new TextEncoder().encode(`blob ${data.length}\0`)
  const all = new Uint8Array(head.length + data.length)
  all.set(head)
  all.set(data, head.length)
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-1', all)))
}

/** Git on Windows often stores `\n` but writes `\r\n`; returns null when there is nothing to convert. */
function withoutCarriageReturns(data: Uint8Array) {
  if (!data.includes(13)) return null
  const out = new Uint8Array(data.length)
  let n = 0
  for (let i = 0; i < data.length; i++) if (data[i] !== 13 || data[i + 1] !== 10) out[n++] = data[i]
  return out.slice(0, n)
}

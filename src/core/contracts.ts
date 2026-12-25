/**
 * The contracts between the interface and everything it can plug into.
 * The interface imports only this file, never an implementation.
 */

/** Files on disk now, or the id of a commit. */
export type Version = 'working' | (string & {})

/** Reads and writes a project folder. Paths use `/` and are relative to the project. */
export interface Folder {
  readonly name: string
  list(dir: string): Promise<FolderEntry[]>
  file(path: string): Promise<File | null>
  /** Given `expected`, writes only if the file still holds that text (empty for no file), and says whether it did. */
  write(path: string, text: string, expected?: string): Promise<boolean>
}
export interface FolderEntry {
  name: string
  dir: boolean
}

/** Code source: files, history and changes at any version. */
export interface CodeSource {
  info(): Promise<RepoInfo>
  files(version: Version): Promise<string[]>
  read(version: Version, path: string): Promise<FileText>
  /** Texts in the order of `paths`; a file that can't be shown is empty. */
  readMany(version: Version, paths: string[]): Promise<string[]>
  /** A file as it is, such as a picture. Null when it doesn't exist or is too large. */
  bytes(version: Version, path: string): Promise<Uint8Array<ArrayBuffer> | null>
  /** Newest first, from the current branch and the main one, or from every branch. */
  log(limit: number, everyBranch: boolean): Promise<Commit[]>
  /** `from` null means everything in `to` is new. */
  changes(from: Version | null, to: Version): Promise<Change[]>
  /** The commit where two branches parted, or null if they share no history. */
  base(a: Version, b: Version): Promise<Version | null>
  diff(from: Version | null, to: Version, change: Change): Promise<FileDiff>
  /** Added and removed line counts, in the order of `changes`. */
  count(from: Version | null, to: Version, changes: Change[]): Promise<[added: number, removed: number][]>
}
export interface RepoInfo {
  /** Null when the folder has no readable Git history; `problem` may say why. */
  head: Version | null
  branch: string | null
  mainBranch: Branch | null
  branches: Branch[]
  problem?: string
}
export interface Branch {
  name: string
  id: Version
}
export interface Commit {
  id: Version
  parents: Version[]
  /** Seconds since 1970. */
  time: number
  author: string
  subject: string
}
export type ChangeKind = 'added' | 'removed' | 'changed' | 'renamed'
export interface Change {
  path: string
  /** Set when renamed. */
  oldPath?: string
  kind: ChangeKind
}
export interface FileText {
  text: string
  /** Why the text is empty, when the file can't be shown. */
  problem?: string
}
/** A changed region, in zero-based lines. */
export type Hunk = [oldStart: number, oldLength: number, newStart: number, newLength: number]
export interface FileDiff {
  before: FileText
  after: FileText
  hunks: Hunk[]
}

/** Coloured text. */
export interface Highlighter {
  highlight(path: string, text: string, signal?: AbortSignal): Promise<Tokens>
}
/** Triples of `start, end, style` within a line; line `n` uses `data[index[n] .. index[n + 1]]`. */
export interface Tokens {
  data: Uint32Array
  index: Uint32Array
}
export const TokenStyle = { keyword: 1, string: 2, type: 3, comment: 4, heading: 5 } as const

/** Symbol links and hover information for one or more languages. */
export interface LanguageProvider {
  readonly name: string
  supports(path: string): boolean
  hover(at: Position): Promise<Hover | null>
  /** The hover text with `count` of the types it mentions opened in place, or null if there aren't that many. */
  openTypes(at: Position, count: number): Promise<Opened | null>
  definition(at: Position): Promise<Place | null>
  references(at: Position): Promise<Place[]>
  /** What uses the symbol, and what it uses. */
  neighbours(at: Position): Promise<Neighbours | null>
  /** The same for a whole file, through its imports. */
  fileNeighbours(version: Version, path: string): Promise<Neighbours | null>
  /** Text of a file only the provider can see, such as built-in library types. */
  source(version: Version, path: string): Promise<string | null>
  /** Files on disk changed, so anything known about the working version is out of date. */
  invalidate(): void
}
export interface Position {
  version: Version
  path: string
  /** Offset into the text, whose line endings are always `\n`. */
  offset: number
}
export interface Place {
  path: string
  offset: number
  length: number
  /** Zero-based. */
  line: number
  name: string
  /** The line's text, for lists. */
  preview: string
}
export interface Hover {
  name: string
  signature: string
  docs: string
  definition: Place | null
}
export interface Opened {
  text: string
  /** The part of the text opened last. */
  start: number
  end: number
}
export interface Neighbours {
  centre: Place
  usedBy: Place[]
  uses: Place[]
}

/** Threads attached to code. */
export interface CommentStore {
  load(): Promise<Thread[]>
  /** Calls back when someone else changes the threads. Returns a function that stops watching. */
  watch(changed: (threads: Thread[]) => void, failed: (message: string) => void): () => void
  add(thread: NewThread): Promise<Thread[]>
  reply(threadId: string, text: string): Promise<Thread[]>
  resolve(threadId: string, resolved: boolean): Promise<Thread[]>
}
export interface Message {
  author: string
  text: string
  /** ISO date. */
  at?: string
  /** A change the message refers to. */
  link?: { path: string; line?: number }
}
export interface Thread {
  id: string
  path: string
  /** One-based. */
  line: number
  side?: 'old' | 'new'
  /** The line's text when the comment was made, used to follow it as code moves. */
  lineText?: string
  resolved?: boolean
  messages: Message[]
}
export type NewThread = Omit<Thread, 'id' | 'messages' | 'resolved'> & { text: string }

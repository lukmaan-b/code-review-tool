import type { CommentStore, Folder, Message, NewThread, Thread } from '../core/contracts.ts'

const DIR = '.review'
const FILE = `${DIR}/comments.json`
const POLL_MS = 1500
/** Characters. Everything in the file is drawn, so a runaway one would stall the page. */
const MAX_LENGTH = 5_000_000
const TRIES = 5

/** Keeps threads in `.review/comments.json`, which the person's AI tool reads and writes too. */
export class FileCommentStore implements CommentStore {
  #folder: Folder
  /** Asks for permission to write, if the browser needs it. */
  #allowWrite: () => Promise<void>
  #seen = ''
  #threads: Thread[] = []
  #queue: Promise<unknown> = Promise.resolve()

  constructor(folder: Folder, allowWrite: () => Promise<void>) {
    this.#folder = folder
    this.#allowWrite = allowWrite
  }

  async load() {
    const file = await this.#folder.file(FILE)
    if (file && file.size > MAX_LENGTH) throw new Error(`${FILE} is too large to show`)
    const text = (await file?.text()) ?? ''
    if (text !== this.#seen) {
      this.#threads = parse(text)
      this.#seen = text
    }
    return this.#threads
  }

  watch(changed: (threads: Thread[]) => void, failed: (message: string) => void) {
    let stopped = false
    let lastError = ''
    let reported = false
    const poll = async () => {
      if (stopped) return
      if (document.visibilityState === 'visible') {
        const before = this.#seen
        try {
          const threads = await this.load()
          if (!stopped && (this.#seen !== before || reported)) changed(threads)
          lastError = ''
          reported = false
        } catch (e) {
          // Another tool may be half way through writing the file, so only a problem that lasts is reported.
          const message = e instanceof Error ? e.message : String(e)
          if (message !== lastError) reported = false
          else if (!stopped && !reported) {
            reported = true
            failed(message)
          }
          lastError = message
        }
      }
      setTimeout(poll, POLL_MS)
    }
    setTimeout(poll, POLL_MS)
    return () => {
      stopped = true
    }
  }

  add({ text, ...rest }: NewThread) {
    return this.#change(threads => [...threads, { id: crypto.randomUUID().slice(0, 8), ...rest, messages: [said(text)] }])
  }

  reply(id: string, text: string) {
    return this.#edit(id, t => ({ ...t, resolved: false, messages: [...t.messages, said(text)] }))
  }

  resolve(id: string, resolved: boolean) {
    return this.#edit(id, t => ({ ...t, resolved }))
  }

  #edit(id: string, edit: (thread: Thread) => Thread) {
    return this.#change(threads => {
      if (!threads.some(t => t.id === id)) throw new Error(`This comment is no longer in ${FILE}`)
      return threads.map(t => (t.id === id ? edit(t) : t))
    })
  }

  /** Applies a change to the newest version of the file, so replies written meanwhile are kept. */
  #change(edit: (threads: Thread[]) => Thread[]): Promise<Thread[]> {
    const job = this.#queue.then(async () => {
      await this.#allowWrite()
      // Keeps the comments out of the project's own Git history.
      if (!(await this.#folder.file(`${DIR}/.gitignore`))) await this.#folder.write(`${DIR}/.gitignore`, '*\n')
      for (let i = 0; i < TRIES; i++) {
        const threads = edit(await this.load())
        const before = this.#seen
        const text = JSON.stringify({ ...rest(before), threads }, null, 2) + '\n'
        if (!(await this.#folder.write(FILE, text, before))) continue
        this.#seen = text
        return (this.#threads = threads)
      }
      throw new Error(`Another program keeps changing ${FILE}. Try again in a moment.`)
    })
    this.#queue = job.catch(() => {})
    return job
  }
}

const said = (text: string): Message => ({ author: 'You', text, at: new Date().toISOString() })

/** Whatever else another tool keeps in the file, which has already been read as valid. */
function rest(text: string): object {
  return text.trim() ? JSON.parse(text) : {}
}

/** Reads the file strictly enough that a mistake in it is reported instead of being overwritten. */
export function parse(text: string): Thread[] {
  if (!text.trim()) return []
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`${FILE} isn’t valid JSON, so comments can’t be shown`)
  }
  const threads = (data as { threads?: unknown })?.threads
  if (!Array.isArray(threads)) throw new Error(`${FILE} needs a “threads” list`)
  const ids = new Set<string>()
  return threads.map((t: Partial<Thread>, i) => {
    const messages = t?.messages
    if (typeof t?.path !== 'string' || !Number.isInteger(t.line) || !Array.isArray(messages) || !messages.every(m => typeof m?.text === 'string'))
      throw new Error(`Comment ${i + 1} in ${FILE} needs a path, a line and messages`)
    // Two threads with one id would be shown as one, and replies would go to both.
    let id = String(t.id ?? `${t.path}:${t.line}:${i}`)
    while (ids.has(id)) id += `-${i}`
    ids.add(id)
    return {
      ...t,
      path: t.path,
      line: t.line!,
      lineText: typeof t.lineText === 'string' ? t.lineText : undefined,
      id,
      messages: messages.map(m => ({ ...m, author: String(m.author ?? 'AI') })),
    }
  })
}

/** The zero-based line a thread belongs to now: its own line, or the nearest one with the same text. */
export function locate(thread: Thread, lines: string[]): { line: number; moved: boolean } {
  const wanted = Math.max(0, Math.min(thread.line - 1, lines.length - 1))
  const text = thread.lineText?.trim()
  if (!text || lines[wanted]?.trim() === text) return { line: wanted, moved: false }
  for (let d = 1; d < lines.length; d++) {
    for (const n of [wanted - d, wanted + d]) if (lines[n]?.trim() === text) return { line: n, moved: false }
  }
  return { line: wanted, moved: true }
}

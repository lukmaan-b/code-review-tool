// Opens the code review tool, and reads and writes its comments. Run it without arguments for help.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

const HELP = `review.mjs list [--all]
review.mjs reply <id> <text | -> [--link path:line] [--as name]
review.mjs add <path:line> <text | -> [--as name]
review.mjs open [path[:line]] [--no-browser]
review.mjs install`

const stop = message => {
  console.error(message)
  process.exit(1)
}

const args = process.argv.slice(2)
const option = name => {
  const at = args.indexOf(name)
  if (at < 0) return undefined
  const [, value] = args.splice(at, 2)
  return value ?? stop(`${name} needs a value`)
}
const flag = name => {
  const at = args.indexOf(name)
  return at >= 0 && !!args.splice(at, 1)
}

/** The nearest folder up from here that has comments, or else the one with the Git repository. */
function findRoot() {
  for (const mark of ['.review', '.git'])
    for (let dir = process.cwd(); ; dir = dirname(dir)) {
      if (existsSync(join(dir, mark))) return dir
      if (dir === dirname(dir)) break
    }
  return process.cwd()
}
const root = findRoot()
const file = join(root, '.review', 'comments.json')

const read = () => (existsSync(file) ? readFileSync(file, 'utf8') : '')
function parse(text) {
  if (!text.trim()) return { threads: [] }
  let data
  try {
    data = JSON.parse(text)
  } catch (e) {
    stop(`${file} isn't valid JSON, so nothing was changed: ${e.message}`)
  }
  if (!Array.isArray(data?.threads)) stop(`${file} needs a "threads" list. Nothing was changed.`)
  return data
}

/** Applies an edit to the newest version of the file, so a comment written meanwhile is kept. */
function change(edit) {
  mkdirSync(dirname(file), { recursive: true })
  const ignore = join(dirname(file), '.gitignore')
  if (!existsSync(ignore)) writeFileSync(ignore, '*\n')
  const draft = `${file}.${process.pid}.tmp`
  for (let i = 0; i < 20; i++) {
    const before = read()
    const data = parse(before)
    edit(data.threads)
    writeFileSync(draft, JSON.stringify(data, null, 2) + '\n')
    try {
      if (read() === before) return renameSync(draft, file)
    } catch {
      // On Windows a file can't be replaced while something is reading it.
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
  }
  rmSync(draft, { force: true })
  stop(`${file} keeps changing or is locked. Try again.`)
}

const linesOf = path => {
  try {
    return readFileSync(join(root, path), 'utf8').split(/\r?\n/)
  } catch {
    return null
  }
}

/** Turns `path:line`, relative to where this runs, into a place in the project. */
function place(text) {
  const [, path, line] = /^(.+):(\d+)$/.exec(text ?? '') ?? stop(`Expected path:line, got ${text ?? 'nothing'}`)
  const inside = relative(root, resolve(path)).replaceAll('\\', '/')
  if (inside.startsWith('../')) stop(`${path} is outside the project`)
  const lines = linesOf(inside) ?? stop(`There is no file ${inside}`)
  if (+line < 1 || +line > lines.length) stop(`${inside} has ${lines.length} lines`)
  return { path: inside, line: +line, lineText: lines[line - 1] }
}

function message(text, extra) {
  const said = (text === '-' ? readFileSync(0, 'utf8') : (text ?? '')).trim() || stop('The comment has no text')
  return { author, text: said, at: new Date().toISOString(), ...extra }
}

/** Where a thread's line is now, found by its text. */
function where({ path, line, lineText, side }) {
  if (side === 'old') return `${path}:${line} (in the code before the change)`
  const lines = linesOf(path)
  if (!lines) return `${path}:${line} (the file is gone)`
  const text = lineText?.trim()
  if (!text || lines[line - 1]?.trim() === text) return `${path}:${line}`
  const found = lines.flatMap((l, i) => (l.trim() === text ? [i + 1] : [])).sort((a, b) => Math.abs(a - line) - Math.abs(b - line))[0]
  return found ? `${path}:${found}` : `${path}:${line} (this line has changed)`
}

const all = flag('--all')
const noBrowser = flag('--no-browser')
const link = option('--link')
const author = option('--as') ?? 'AI'
const [command, target, text, extra] = args
if (extra !== undefined) stop(`Put the text in quotes, or pass - and send it on standard input.\n\n${HELP}`)

if (command === 'list') {
  const threads = parse(read()).threads.filter(t => all || (!t.resolved && t.messages?.at(-1)?.author === 'You'))
  if (!threads.length) console.log(all ? 'No comments.' : 'Nothing is waiting for you.')
  for (const t of threads) {
    console.log(`${t.id}  ${where(t)}${t.resolved ? '  [resolved]' : ''}`)
    if (t.lineText?.trim()) console.log(`  > ${t.lineText.trim()}`)
    for (const m of t.messages ?? []) console.log(`  ${m.author ?? 'AI'}: ${String(m.text).replaceAll('\n', '\n    ')}`)
    console.log()
  }
} else if (command === 'reply') {
  const at = link && place(link)
  const answer = message(text, at && { link: { path: at.path, line: at.line } })
  change(threads => {
    const thread = threads.find(t => String(t.id) === target) ?? stop(`There is no thread ${target}. Run list --all to see them.`)
    thread.messages.push(answer)
  })
  console.log(`Replied to ${target}`)
} else if (command === 'add') {
  const thread = { id: randomUUID().slice(0, 8), ...place(target), side: 'new', messages: [message(text)] }
  change(threads => threads.push(thread))
  console.log(`Added ${thread.id} on ${thread.path}:${thread.line}`)
} else if (command === 'open') {
  try {
    const { open } = await import('./open.ts')
    const opened = await open(target, !noBrowser)
    console.log(`Opened ${opened.root}\n${opened.url}`)
  } catch (e) {
    stop(e.message)
  }
} else if (command === 'install') {
  try {
    const { setUp } = await import('./open.ts')
    console.log((await setUp()) ? 'Installed.' : 'Everything is already here.')
  } catch (e) {
    stop(e.message)
  }
} else if (command === 'serve') {
  // How `open` starts the server. Not meant to be run by hand.
  const { start } = await import('./serve.ts')
  start()
} else {
  console.log(HELP)
  process.exit(command ? 1 : 0)
}

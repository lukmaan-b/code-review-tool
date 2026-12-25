import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { deflateSync } from 'node:zlib'
import type { Change, Folder } from '../src/core/contracts.ts'
import { parseIndex } from '../src/git/gitIndex.ts'
import { GitReader, TooLarge, ZERO } from '../src/git/reader.ts'
import { LocalRepo } from '../src/git/repo.ts'
import { nodeFolder, nodeSyncRead } from './nodeFolder.ts'

const wasm = new WebAssembly.Module(readFileSync(new URL('../src/git/git.wasm', import.meta.url)))
const VUE = new URL('../fixtures/vue-core', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const open = (dir: string) => new LocalRepo(nodeFolder(dir), wasm, nodeSyncRead)
const gitIn = (dir: string) => (...args: string[]) =>
  execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
const summary = (changes: Change[]) =>
  changes.map(c => `${{ added: 'A', removed: 'D', changed: 'M', renamed: 'R' }[c.kind]} ${c.path}`).sort()

const vue = gitIn(VUE)
const repo = open(VUE)

test('log matches git', async () => {
  const expected = vue('log', '--branches', '--remotes', 'HEAD', '--format=%H|%P|%ct|%an|%s').trim().split('\n')
  const mine = (await repo.log(1e6, true)).map(c => [c.id, c.parents.join(' '), c.time, c.author, c.subject].join('|'))
  assert.equal(mine.length, expected.length)
  assert.deepEqual(mine.toSorted(), expected.toSorted())
})

test('comparing commits matches git', async () => {
  const ids = vue('rev-list', '--first-parent', 'HEAD').trim().split('\n')
  for (const [a, b] of [[1, 0], [40, 0], [900, 700], [ids.length - 1, 0], [0, 300]]) {
    const args = ['diff', '--no-renames', '--name-status', ids[a], ids[b]]
    const expected = vue(...args).trim().split('\n').map(l => l.replace('\t', ' ')).sort()
    const mine = (await repo.changes(ids[a], ids[b])).flatMap(c =>
      c.kind === 'renamed'
        ? [{ path: c.path, kind: 'added' as const }, { path: c.oldPath!, kind: 'removed' as const }]
        : [c],
    )
    assert.deepEqual(summary(mine), expected)
  }
})

test('file contents and line counts match git', async () => {
  const [to, from] = vue('rev-list', '--first-parent', '--max-count=400', 'HEAD').trim().split('\n').filter((_, i) => i === 0 || i === 399)
  const changes = (await repo.changes(from, to)).filter(c => c.kind === 'changed')
  assert.ok(changes.length > 50)
  let mine = 0
  let theirs = 0
  const counts = await repo.count(from, to, changes)
  const lines = new Map(
    vue('diff', '--no-renames', '--numstat', '--diff-algorithm=minimal', from, to).trim().split('\n').map(l => {
      const [a, d, p] = l.split('\t')
      return [p, [Number(a), Number(d)]]
    }),
  )
  changes.forEach((c, i) => {
    const [added, removed] = lines.get(c.path)!
    // The balance is fixed by the contents; the totals depend on the algorithm.
    assert.equal(counts[i][0] - counts[i][1], added - removed, c.path)
    mine += counts[i][0] + counts[i][1]
    theirs += added + removed
  })
  assert.ok(mine <= theirs * 1.1, `${mine} changed lines against git's smallest ${theirs}`)
  for (const c of changes.slice(0, 40)) {
    const text = vue('show', `${to}:${c.path}`).replaceAll('\r\n', '\n').replace(/^\uFEFF/, '')
    assert.equal((await repo.read(to, c.path)).text, text)
  }
})

test('merge bases match git', async () => {
  const { branches, head } = await repo.info()
  for (const b of branches.slice(0, 25)) {
    let expected: string[] = []
    try {
      expected = vue('merge-base', '--all', head!, b.id).trim().split('\n')
    } catch {}
    const mine = await repo.base(head!, b.id)
    assert.ok(mine ? expected.includes(mine) : !expected.length, b.name)
  }
})

const dir = mkdtempSync(join(tmpdir(), 'review-'))
after(() => rmSync(dir, { recursive: true, force: true }))

test('uncommitted changes, ignored files, loose objects and new commits', async () => {
  const git = gitIn(dir)
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  git('config', 'core.autocrlf', 'true')
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text)
  write('.gitignore', '*.log\n!keep.log\n')
  write('same.txt', 'one\r\ntwo\r\n')
  write('edit.txt', 'one\ntwo\n')
  write('gone.txt', 'gone\n')
  write('move.txt', 'a file that moves\n')
  git('add', '.')
  git('commit', '-qm', 'First')
  const r = open(dir)
  const { head, branch, mainBranch } = await r.info()
  assert.equal(branch, 'main')
  assert.equal(mainBranch?.id, head)
  assert.deepEqual(await r.changes(head, 'working'), [])

  write('edit.txt', 'one\nTWO\nthree\n')
  write('new.txt', 'new\n')
  write('skip.log', 'x')
  write('keep.log', 'x\n')
  unlinkSync(join(dir, 'gone.txt'))
  git('mv', 'move.txt', 'moved.txt')
  write('same.txt', 'one\r\ntwo\r\n')
  const changes = await r.changes(head, 'working')
  assert.deepEqual(summary(changes), ['A keep.log', 'A new.txt', 'D gone.txt', 'M edit.txt', 'R moved.txt'])
  const edit = changes.find(c => c.path === 'edit.txt')!
  assert.deepEqual((await r.diff(head, 'working', edit)).hunks, [[1, 1, 1, 2]])
  assert.deepEqual(await r.count(head, 'working', [edit]), [[2, 1]])

  git('add', '-A')
  git('commit', '-qm', 'Second')
  git('gc', '-q')
  const next = await r.info()
  assert.notEqual(next.head, head)
  assert.deepEqual((await r.log(10, false)).map(c => c.subject), ['Second', 'First'])
  assert.deepEqual(await r.changes(next.head, 'working'), [])
})

test('a folder without git still lists files', async () => {
  const r = open(join(VUE, 'packages', 'shared'))
  assert.equal((await r.info()).head, null)
  assert.ok((await r.files('working')).includes('src/index.ts'))
})

/** A new repo with one commit of the given files. */
function newRepo(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), 'review-'))
  after(() => rmSync(root, { recursive: true, force: true }))
  const git = gitIn(root)
  const write = (path: string, text: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const commit = (subject: string) => {
    git('add', '-A')
    git('commit', '-qm', subject)
  }
  git('init', '-q', '-b', 'main')
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com'], ['core.autocrlf', 'false']]) git('config', key, value)
  for (const [path, text] of Object.entries(files)) write(path, text)
  commit('First')
  return { root, git, write, commit }
}
const packs = (root: string) => {
  const dir = join(root, '.git/objects/pack')
  return readdirSync(dir).map(n => join(dir, n))
}

test('history survives Git replacing the packs being read', async () => {
  const { root, git, write, commit } = newRepo({ 'a.txt': 'one\n' })
  git('gc', '-q')
  const r = open(root)
  const { head } = await r.info()
  write('a.txt', 'two\n')
  commit('Second')
  git('gc', '-q', '--prune=now')
  // Nothing was read from the first pack before it was deleted.
  assert.deepEqual(await Promise.all([r.log(10, false), r.read(head!, 'a.txt')]), [await open(root).log(10, false).then(all => all.slice(1)), { text: 'one\n' }])
  assert.deepEqual((await r.info().then(() => r.log(10, false))).map(c => c.subject), ['Second', 'First'])
})

test('a damaged pack doesn’t hide the files, and a damaged index is ignored', async () => {
  const { root, git, write } = newRepo({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  write('a.txt', 'two\n')
  const index = join(root, '.git/index')
  const whole = readFileSync(index)
  for (let length = 12; length < whole.length - 20; length += 7) assert.ok((parseIndex(whole.subarray(0, length))?.size ?? 0) <= 2)
  truncateSync(index, 80)
  const r = open(root)
  const { head } = await r.info()
  assert.deepEqual(summary(await r.changes(head, 'working')), ['M a.txt'])
  writeFileSync(index, whole)
  git('gc', '-q')
  const idx = packs(root).find(p => p.endsWith('.idx'))!
  rmSync(idx, { force: true })
  writeFileSync(idx, 'nonsense')
  const damaged = open(root)
  assert.ok((await damaged.info()).head)
  assert.deepEqual(await damaged.files('working'), ['a.txt', 'b.txt'])
  await assert.rejects(damaged.changes(head, 'working'), /missing/)
})

test('an edit in the same second as a commit is noticed, even when the size is the same', async () => {
  const { root, git, write } = newRepo({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  const path = join(root, 'a.txt')
  const second = Math.floor(statSync(path).mtimeMs / 1000)
  utimesSync(path, second, second + 0.2)
  git('add', '-A')
  utimesSync(join(root, '.git/index'), second, second + 0.5)
  const r = open(root)
  const { head } = await r.info()
  assert.deepEqual(await r.changes(head, 'working'), [])
  write('a.txt', 'two\n')
  utimesSync(path, second, second + 0.7)
  assert.deepEqual(summary(await r.changes(head, 'working')), ['M a.txt'])
})

test('links, files a sparse checkout leaves out and repos inside the repo aren’t changes', async () => {
  const { root, git, write } = newRepo({ 'a.txt': 'a\n', 'far/b.txt': 'b\n' })
  const target = execFileSync('git', ['-C', root, 'hash-object', '-w', '--stdin'], { input: 'a.txt', encoding: 'utf8' }).trim()
  git('update-index', '--add', '--cacheinfo', `120000,${target},link`)
  git('commit', '-qm', 'Link')
  git('update-index', '--skip-worktree', 'far/b.txt')
  unlinkSync(join(root, 'far/b.txt'))
  write('inner/c.txt', 'c\n')
  gitIn(join(root, 'inner'))('init', '-q')
  const r = open(root)
  const { head } = await r.info()
  assert.deepEqual(await r.changes(head, 'working'), [])
  assert.ok((await r.files('working')).includes('inner/c.txt'))
})

test('the oldest commit of a shallow clone can be opened', async () => {
  const { root, write, commit } = newRepo({ 'a.txt': 'one\n' })
  write('a.txt', 'two\n')
  commit('Second')
  const copy = mkdtempSync(join(tmpdir(), 'review-'))
  after(() => rmSync(copy, { recursive: true, force: true }))
  gitIn(copy)('clone', '-q', '--depth', '1', 'file://' + root.replaceAll('\\', '/').replace(/^(\w:)/, '/$1'), '.')
  const [only, ...rest] = await open(copy).log(10, false)
  assert.deepEqual([only.subject, only.parents, rest.length], ['Second', [], 0])
})

test('files being written to, missing, or too large don’t stop the rest', async () => {
  const { root, write } = newRepo({ 'a.txt': 'one\n', 'b.txt': 'b\n' })
  write('a.txt', 'two\n')
  write('big.bin', '')
  const inner = nodeFolder(root)
  let failures = 0
  const folder: Folder = {
    ...inner,
    async file(path) {
      const file = await inner.file(path)
      if (path === 'big.bin') Object.defineProperty(file, 'size', { value: 5e9 })
      if ((path === 'a.txt' && failures++ % 3 < 2) || path === 'big.bin' || path === 'locked.txt')
        file!.arrayBuffer = () => Promise.reject(new DOMException('x', 'NotReadableError'))
      return file
    },
  }
  write('locked.txt', 'x')
  const r = new LocalRepo(folder, wasm, nodeSyncRead)
  const { head } = await r.info()
  assert.equal((await r.read('working', 'a.txt')).text, 'two\n')
  assert.deepEqual(summary(await r.changes(head, 'working')), ['A big.bin', 'A locked.txt', 'M a.txt'])
  assert.match((await r.read('working', 'big.bin')).problem!, /too large/)
  assert.match((await r.read('working', 'gone.txt')).problem!, /exist/)
  await assert.rejects(r.read('working', 'locked.txt'), /locked\.txt can’t be read/)
  assert.deepEqual(await r.readMany('working', ['locked.txt', 'b.txt']), ['', 'b\n'])
})

test('the built reader refuses hostile data and keeps working', async () => {
  const objects = new Map<string, Uint8Array>()
  const id = (n: number) => n.toString(16).padStart(40, '0')
  const add = (n: number, kind: string, body: Buffer | string) => objects.set(id(n), deflateSync(Buffer.concat([Buffer.from(`${kind} ${body.length}\0`), Buffer.from(body)])))
  const folderOf = (mode: string, n: number) => Buffer.concat([Buffer.from(`${mode} a\0`), Buffer.from(id(n), 'hex')])
  add(1, 'tree', folderOf('40000', 1))
  add(2, 'commit', `tree ${id(1)}\n\nEndless\n`)
  add(3, 'blob', 'fine')
  add(4, 'blob', Buffer.alloc(300 * 1024 * 1024))
  const git = new GitReader(wasm, async i => objects.get(i) ?? null)
  await assert.rejects(git.compare(ZERO, id(2)), /too deeply/)
  await assert.rejects(git.blob(id(4)), TooLarge)
  // A count that would overflow 32 bits when multiplied by the size of an entry.
  const idx = new Uint8Array(1100)
  idx.set([0xff, 0x74, 0x4f, 0x63, 0, 0, 0, 2])
  new DataView(idx.buffer).setUint32(8 + 255 * 4, 0x92492493)
  assert.throws(() => git.addPack(idx, 100, () => new Uint8Array()), /truncated pack index/)
  assert.equal(git.broken, false)
  assert.equal(new TextDecoder().decode(await git.blob(id(3))), 'fine')
})

test('a picture comes back byte for byte, now and from history', async () => {
  const path = 'packages-private/sfc-playground/public/logo.svg'
  const head = vue('rev-parse', 'HEAD').trim()
  const expected = execFileSync('git', ['-C', VUE, 'show', `${head}:${path}`])
  assert.deepEqual(Buffer.from((await repo.bytes(head, path))!), expected)
  assert.deepEqual(Buffer.from((await repo.bytes('working', path))!), readFileSync(join(VUE, path)))
  assert.equal(await repo.bytes(head, 'gone.png'), null)
})

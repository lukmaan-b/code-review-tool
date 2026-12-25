import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { before, test } from 'node:test'
import { LocalRepo } from '../src/git/repo.ts'
import { highlight } from '../src/highlight/lezer.ts'
import { ProjectFiles } from '../src/language/projectFiles.ts'
import { restarting } from '../src/language/restart.ts'
import { TypeScriptProvider } from '../src/language/typescript.ts'
import { nodeFolder, nodeSyncRead } from './nodeFolder.ts'

const VUE = new URL('../fixtures/vue-core', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')
const folder = nodeFolder(VUE)
const repo = new LocalRepo(folder, new WebAssembly.Module(readFileSync(new URL('../src/git/git.wasm', import.meta.url))), nodeSyncRead)
const REF = 'packages/reactivity/src/ref.ts'
let ts: TypeScriptProvider
let wasm: WebAssembly.Module
let text: string

before(async () => {
  const url = new URL('../node_modules/@typescript/typescript-wasip1-wasm/lib/tsc.wasm', import.meta.url)
  wasm = await WebAssembly.compile(readFileSync(url))
  ts = await TypeScriptProvider.create(wasm, repo, folder)
  text = (await repo.read('working', REF)).text
})
const at = (snippet: string, version = 'working') => ({ version, path: REF, offset: text.indexOf(snippet) })

test('go to definition crosses files', async () => {
  const place = await ts.definition(at('isReactive('))
  assert.equal(place?.path, 'packages/reactivity/src/reactive.ts')
  assert.equal(place?.name, 'isReactive')
  const target = (await repo.read('working', place!.path)).text
  assert.equal(target.slice(place!.offset, place!.offset + place!.length), 'isReactive')
  assert.match(target.split('\n')[place!.line], /function isReactive/)
})

test('hover gives types and docs', async () => {
  const hover = await ts.hover(at('isReactive('))
  assert.equal(hover?.signature, '(value: unknown) => boolean')
  assert.match(hover!.docs, /proxy created by/)
  assert.equal(await ts.hover(at('import {')), null)
})

test('types open one at a time, nearest first', async () => {
  const code = `interface Item { price: number; next?: Item }
type Status = 'open' | 'done'
enum Level { Low, High = 5 }
interface Order { items: Item[]; status?: Status; level: Level; by: Promise<Person | null>; toString(): string }
interface Person { 'full name': string; orders: Order[] }
export function total(order: Order, scale = 1, ...rest: Item[]): number { return 0 }
export const plain = (n: number) => n
interface Long {
  a: Item
  b: string
  c: string
  d: string
  e: string
  f: string
  g: string
}
interface Run extends Function { id: Item }
`
  const source = { files: async () => ['a.ts', 'tsconfig.json'], readMany: async (_: string, paths: string[]) => paths.map(p => (p === 'a.ts' ? code : '{"compilerOptions":{"strict":true}}')) }
  const small = await TypeScriptProvider.create(wasm, source, { name: '', list: async () => [], file: async () => null, write: async () => true })
  const open = (name: string, count: number) => small.openTypes({ version: 'working', path: 'a.ts', offset: code.indexOf(name) }, count)
  const latest = async (name: string, count: number) => {
    const o = await open(name, count)
    return o && o.text.slice(o.start, o.end)
  }
  assert.equal((await open('total(', 1))?.text, `(order: {
  items: Item[]
  status?: Status
  level: Level
  by: Promise<Person | null>
  toString: () => string
}, scale?: number, ...rest: Item[]) => number`)
  // `rest` is as near as \`order\`, so its Item comes before what's inside Order.
  assert.equal(await latest('total(', 2), '{\n  price: number\n  next?: Item\n}')
  assert.equal(await latest('total(', 3), '"done" | "open"')
  assert.equal(await latest('total(', 4), '{\n    Low = 0\n    High = 5\n  }')
  assert.equal(await latest('total(', 5), '{\n    "full name": string\n    orders: Order[]\n  }')
  assert.equal(await open('total(', 6), null)
  assert.equal(await open('plain =', 1), null)
  // A short declaration is already shown whole; a long one is shown whole first.
  assert.equal((await open('Person {', 1))?.text.split('\n')[2], '  orders: {')
  assert.match((await open('Long {', 1))!.text, /^interface Long \{\n  a: Item\n[^]*g: string\n\}$/)
  assert.match((await open('Long {', 2))!.text, /a: \{\n    price: number/)
  assert.doesNotMatch((await open('Run extends', 1))!.text, /apply/)
})

test('references exclude the declaration and imports', async () => {
  const refs = await ts.references(at('isReactive('))
  assert.ok(refs.length > 50, `${refs.length}`)
  assert.ok(refs.every(r => r.name === 'isReactive' && !/^(import|export) \{/.test(r.preview)))
})

test('neighbours of a function and a file', async () => {
  const graph = await ts.neighbours({ ...at('createRef(value'), offset: text.indexOf('function createRef') + 9 })
  assert.equal(graph?.centre.name, 'createRef')
  assert.deepEqual(graph!.usedBy.map(p => p.name).sort(), ['ref', 'shallowRef'])
  assert.deepEqual(graph!.uses.map(p => p.name).sort(), ['RefImpl', 'isRef'])
  const file = await ts.fileNeighbours('working', REF)
  assert.ok(file!.uses.some(p => p.path === 'packages/reactivity/src/dep.ts'))
  assert.ok(file!.usedBy.some(p => p.path === 'packages/reactivity/src/index.ts'))
})

test('built-in library types can be opened', async () => {
  const path = 'packages/shared/src/general.ts'
  const source = (await repo.read('working', path)).text
  const place = await ts.definition({ version: 'working', path, offset: source.indexOf('Object.assign') + 7 })
  assert.ok(place && !place.path.startsWith('packages'), place?.path)
  assert.match((await ts.source('working', place!.path))!, /interface ObjectConstructor/)
})

test('navigation works on an old commit', async () => {
  const old = execFileSync('git', ['-C', VUE, 'rev-parse', 'v3.4.0'], { encoding: 'utf8' }).trim()
  const source = (await repo.read(old, REF)).text
  const place = await ts.definition({ version: old, path: REF, offset: source.indexOf('isReactive(') })
  assert.equal(place?.path, 'packages/reactivity/src/reactive.ts')
  const target = (await repo.read(old, place!.path)).text
  assert.equal(target.slice(place!.offset, place!.offset + 10), 'isReactive')
})

test('an odd package file doesn’t stop the others from loading', async () => {
  const files: Record<string, string> = { 'node_modules/odd/package.json': 'null', 'node_modules/fine/package.json': '{}', 'node_modules/fine/index.d.ts': 'export {}' }
  const source = { files: async () => ['a.ts'], readMany: async () => ['import "odd"\nimport "fine"'] }
  const list = async (dir: string) => Object.keys(files).filter(p => p.startsWith(dir + '/')).map(p => ({ name: p.slice(dir.length + 1), dir: false }))
  const project = await ProjectFiles.load(source, { name: '', list, file: async p => (p in files ? new File([files[p]], p) : null), write: async () => true }, 'working', null)
  assert.ok(project.texts.has('node_modules/fine/index.d.ts'))
})

test('highlighting splits tokens by line', async () => {
  const source = 'const a = `x\ny`\n// note\nlet b: Foo'
  const tokens = await highlight('a.ts', source)
  const lines = source.split('\n').map((line, n) => {
    const out = []
    for (let i = tokens!.index[n]; i < tokens!.index[n + 1]; i += 3) out.push([line.slice(tokens!.data[i], tokens!.data[i + 1]), tokens!.data[i + 2]])
    return out
  })
  assert.deepEqual(lines, [[['const', 1], ['`x', 2]], [['y`', 2]], [['// note', 4]], [['let', 1], ['Foo', 3]]])
  assert.equal(await highlight('LICENSE', 'x'), null)
})

// TypeScript crashes on these unless their config is loaded beforehand.
test('the first file opened can be one the config leaves out', async () => {
  const path = 'eslint.config.js'
  const fresh = await TypeScriptProvider.create(wasm, repo, folder)
  const code = (await repo.read('working', path)).text
  const hover = await fresh.hover({ version: 'working', path, offset: code.indexOf('DOMGlobals') })
  assert.equal(hover?.signature, 'string[]')
  assert.ok(await fresh.definition(at('isReactive(')))
  fresh.invalidate()
  assert.ok(await fresh.fileNeighbours('working', 'scripts/build.js'))
  assert.equal(await fresh.fileNeighbours('working', 'gone.ts'), null)
})

test('a crash restarts the provider and tries again', async () => {
  let made = 0
  const always = { boom: () => { throw new WebAssembly.RuntimeError('unreachable') }, no: () => { throw new Error('ordinary') } }
  const p = restarting(async () => (made++ ? { ...always, once: () => 'fine' } : { ...always, once: always.boom }))
  assert.equal(await p.call('once', []), 'fine')
  assert.equal(made, 2)
  await assert.rejects(p.call('boom', []), /It has restarted/)
  await assert.rejects(p.call('no', []), /ordinary/)
  assert.equal(await p.call('once', []), 'fine')
})

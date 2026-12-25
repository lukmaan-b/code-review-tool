// Puts the app into one script in `skills/code-review-tool`, the folder people install. Run it after a build.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { brotliCompress, constants } from 'node:zlib'
import { build } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const out = join(root, 'skills', 'code-review-tool')
const hash = data => createHash('sha256').update(data).digest('hex').slice(0, 16)

const pack = data => promisify(brotliCompress)(data, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: data.length } })

// TypeScript stays out: `install` gets the same file from npm, checked against the lock file.
const TYPESCRIPT = '@typescript/typescript-wasip1-wasm'
const locked = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages[`node_modules/${TYPESCRIPT}`]
const compiler = readFileSync(join(root, 'node_modules', TYPESCRIPT, 'lib', 'tsc.wasm'))
const asset = readdirSync(join(root, 'dist', 'assets')).find(n => /^tsc-.*\.wasm$/.test(n))
if (!asset || !readFileSync(join(root, 'dist', 'assets', asset)).equals(compiler)) throw new Error('dist has another TypeScript than node_modules. Build again.')
const typescript = {
  path: new URL(locked.resolved).pathname,
  integrity: locked.integrity,
  file: 'package/lib/tsc.wasm',
  size: compiler.length,
  name: `typescript-${locked.version}.wasm`,
  asset: `assets/${asset}`,
}

const names = ['index.html', ...readdirSync(join(root, 'dist', 'assets')).filter(n => n !== asset).map(n => `assets/${n}`)]
const files = await Promise.all(names.map(async name => `//${name} ${(await pack(readFileSync(join(root, 'dist', name)))).toString('base64')}`))

const result = await build({
  root,
  configFile: false,
  logLevel: 'warn',
  define: { BUNDLE: JSON.stringify('BUNDLE_ID'), TYPESCRIPT: JSON.stringify(typescript) },
  build: { ssr: 'cli/review.mjs', target: 'node20', write: false, minify: false, rolldownOptions: { output: { codeSplitting: false } } },
})
const chunks = result.output.filter(o => o.type === 'chunk')
if (chunks.length !== 1) throw new Error(`Expected one script, got ${chunks.map(c => c.fileName).join(', ')}`)
const outside = [...chunks[0].imports, ...chunks[0].dynamicImports].filter(i => !i.startsWith('node:'))
if (outside.length) throw new Error(`The script still needs ${outside.join(', ')}`)
const code = chunks[0].code.trimEnd()
const script = `${code.replaceAll('BUNDLE_ID', hash(code + files.join()))}\n//packed-app\n${files.join('\n')}\n`

writeFileSync(join(out, 'review.mjs'), script)
writeFileSync(join(out, 'LICENSES.txt'), licences())
console.log(`${out}\nOne script, ${(script.length / 1e3).toFixed(0)} KB`)

/** The app contains other people's code, whose licences ask for their notices to be passed on. */
function licences() {
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages
  const seen = new Set()
  const parts = []
  const visit = (name, from) => {
    // The nearest copy, as Node looks for it.
    let path = from
    while (path && !lock[`${path}/node_modules/${name}`]) path = path.replace(/(^|\/)node_modules\/(@[^/]+\/)?[^/]+$/, '')
    const at = path ? `${path}/node_modules/${name}` : `node_modules/${name}`
    if (seen.has(at) || !lock[at]) return
    seen.add(at)
    const dir = join(root, at)
    const texts = readdirSync(dir).filter(f => /^(licen[cs]e|notice)/i.test(f)).map(f => readFileSync(join(dir, f), 'utf8').trim())
    parts.push(`${name} ${lock[at].version} (${lock[at].license ?? 'see below'})\n\n${texts.join('\n\n')}`)
    for (const dep of Object.keys(lock[at].dependencies ?? {})) visit(dep, at)
  }
  for (const name of [...Object.keys(lock[''].dependencies), '@typescript/typescript-wasip1-wasm']) visit(name, '')
  parts.push(`In the Git reader:\n\n${readFileSync(join(root, 'crates/git/LICENSES.txt'), 'utf8').trim()}`)
  return `Code review tool\n\n${readFileSync(join(root, 'LICENSE'), 'utf8').trim()}\n\n${'-'.repeat(80)}\n\nIt contains the following.\n\n${parts.sort().join(`\n\n${'-'.repeat(80)}\n\n`)}\n`
}

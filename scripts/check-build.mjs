// Checks promises about the built page that are easy to break without noticing. Run it after `vite build`.
import { readdirSync, readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'

// The aim is 100 KB. The rest allows for small differences between compressors.
const LIMIT = 104_000
const dist = new URL('../dist/', import.meta.url)
const assets = readdirSync(new URL('assets/', dist))
const read = name => readFileSync(new URL(name, dist))
const problems = []

const html = read('index.html').toString()
const policy = html.indexOf('Content-Security-Policy')
if (policy < 0 || policy > html.indexOf('<script')) problems.push('index.html needs its Content-Security-Policy before any script')
if (/<script(?![^>]*\bsrc=)|<style|\son\w+=/.test(html)) problems.push('index.html has inline code or styles, which its Content-Security-Policy blocks')

if (/(?:src|href)="\//.test(html)) problems.push('index.html has an address from the root of the site, so it only works there')

for (const name of assets.filter(n => n.endsWith('.js')))
  if (/["'`]stored["'`]/.test(read(`assets/${name}`))) problems.push(`${name} contains development-only code`)

// Everything needed to show a project. Language colours and TypeScript load later.
const first = assets.filter(n => /^(index|repo\.worker|highlight\.worker|git)-/.test(n))
const size = first.reduce((sum, n) => sum + gzipSync(read(`assets/${n}`), { level: 9 }).length, 0)
if (first.length !== 5) problems.push(`Expected 5 files in the first download, found ${first.length}: ${first.join(', ')}`)
if (size > LIMIT) problems.push(`The first download is ${size} bytes compressed, over the limit of ${LIMIT}`)

for (const p of problems) console.error(p)
if (problems.length) process.exit(1)
console.log(`First download: ${(size / 1000).toFixed(1)} KB compressed`)

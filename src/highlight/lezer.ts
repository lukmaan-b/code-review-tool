import type { Parser } from '@lezer/common'
import { highlightTree, tagHighlighter, tags as t } from '@lezer/highlight'
import { type Tokens, TokenStyle as S } from '../core/contracts.ts'

type Load = () => Promise<Parser>
const js = (dialect: string): Load => async () => (await import('@lezer/javascript')).parser.configure({ dialect })
const html: Load = async () => (await import('@lezer/html')).parser
const cpp: Load = async () => (await import('@lezer/cpp')).parser
const css: Load = async () => (await import('@lezer/css')).parser
const xml: Load = async () => (await import('@lezer/xml')).parser

/** To add a language, add its file extensions and its parser here. */
const LANGUAGES: [extensions: string, load: Load][] = [
  ['ts mts cts', js('ts')],
  ['tsx', js('ts jsx')],
  ['js mjs cjs jsx', js('jsx')],
  ['json jsonc json5 webmanifest', async () => (await import('@lezer/json')).parser],
  ['css scss less', css],
  ['html htm vue svelte astro', html],
  ['md markdown mdx', async () => (await import('@lezer/markdown')).parser],
  ['rs', async () => (await import('@lezer/rust')).parser],
  ['py pyi', async () => (await import('@lezer/python')).parser],
  ['go', async () => (await import('@lezer/go')).parser],
  ['java', async () => (await import('@lezer/java')).parser],
  ['c h cc cpp cxx hpp hh', cpp],
  ['yml yaml', async () => (await import('@lezer/yaml')).parser],
  ['xml svg xaml plist csproj', xml],
]
const byExtension = new Map(LANGUAGES.flatMap(([exts, load]) => exts.split(' ').map(e => [e, load] as const)))
const loaded = new Map<Load, Promise<Parser>>()

const styles = tagHighlighter([
  { tag: [t.keyword, t.self, t.null, t.bool, t.tagName, t.processingInstruction], class: String(S.keyword) },
  { tag: [t.string, t.regexp, t.special(t.string), t.monospace], class: String(S.string) },
  { tag: [t.typeName, t.className, t.namespace, t.attributeName, t.link, t.url], class: String(S.type) },
  { tag: [t.comment, t.meta], class: String(S.comment) },
  { tag: t.heading, class: String(S.heading) },
])

const MAX_LENGTH = 5_000_000

export async function highlight(path: string, text: string): Promise<Tokens | null> {
  const load = byExtension.get(path.slice(path.lastIndexOf('.') + 1).toLowerCase())
  if (!load || text.length > MAX_LENGTH) return null
  let parser = loaded.get(load)
  if (!parser) {
    loaded.set(load, (parser = load()))
    // Try the download again next time if it failed.
    parser.catch(() => loaded.delete(load))
  }
  const tree = (await parser).parse(text)

  const starts = [0]
  for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) starts.push(at + 1)
  const index = new Uint32Array(starts.length + 1)
  const data: number[] = []
  let line = 0
  highlightTree(tree, styles, (from, to, name) => {
    const style = Number(name.split(' ')[0])
    while (line + 1 < starts.length && starts[line + 1] <= from) index[++line] = data.length
    while (from < to) {
      const next = starts[line + 1] ?? text.length + 1
      const end = Math.min(to, next - 1)
      if (end > from) data.push(from - starts[line], end - starts[line], style)
      from = next
      if (from < to) index[++line] = data.length
    }
  })
  while (line < starts.length) index[++line] = data.length
  return { data: Uint32Array.from(data), index }
}

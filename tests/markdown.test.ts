import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { linkFrom } from '../src/markdown/links.ts'
import { type Block, parse, plain } from '../src/markdown/parse.ts'

const only = async (text: string) => {
  const blocks = await parse(text)
  assert.equal(blocks.length, 1, text)
  return blocks[0]
}
const kids = async (text: string) => {
  const b = await only(text)
  assert.ok(b.kind === 'paragraph')
  return b.kids
}

test('text keeps its meaning and loses its marks', async () => {
  assert.deepEqual(await kids('a **b *c*** ~~d~~ `` e`f `` &amp; \\* <br> &#x41;'), [
    'a ', { kind: 'strong', kids: ['b ', { kind: 'em', kids: ['c'] }] }, ' ', { kind: 'strike', kids: ['d'] }, ' ', { kind: 'code', text: 'e`f' }, ' & * ', { kind: 'break' }, ' A',
  ])
  assert.deepEqual(await kids('[a *b*](x.md "t") ![pic](p.png) https://x.dev www.y.dev <me@z.dev>'), [
    { kind: 'link', href: 'x.md', kids: ['a ', { kind: 'em', kids: ['b'] }] }, ' ', { kind: 'image', src: 'p.png', alt: 'pic' }, ' ',
    { kind: 'link', href: 'https://x.dev', kids: ['https://x.dev'] }, ' ', { kind: 'link', href: 'https://www.y.dev', kids: ['www.y.dev'] }, ' ', { kind: 'link', href: 'mailto:me@z.dev', kids: ['me@z.dev'] },
  ])
})

test('named links are found, and plain brackets stay brackets', async () => {
  const [p] = await parse('[One][r], [r], [r][] and [nope] [x]\n\n[R]: <a b.md>\n')
  assert.ok(p.kind === 'paragraph')
  assert.deepEqual(p.kids.filter(k => typeof k !== 'string').map(k => 'href' in k && k.href), ['a b.md', 'a b.md', 'a b.md'])
  assert.equal(plain(p.kids), 'One, r, r and [nope] [x]')
})

test('HTML is only ever text', async () => {
  assert.deepEqual(await only('<script>alert(1)</script>'), { kind: 'html', line: 0, end: 0, text: '<script>alert(1)</script>' })
  assert.deepEqual(await kids('a <img src=x onerror=alert(1)> <!-- hidden -->'), ['a ', { kind: 'html', text: '<img src=x onerror=alert(1)>' }, ' ', { kind: 'html', text: '<!-- hidden -->' }])
})

test('blocks know their lines, even in quotes and lists', async () => {
  const text = '---\nname: x\n---\n# Hi there!\n\n> one\n> two\n>\n> ```ts\n> const a = 1\n> ```\n\n3. a\n   - [x] b\n   - [ ] c\n4. d\n\n# Hi there\n\n***\n'
  const [front, h1, quote, list, h2, rule] = await parse(text)
  assert.ok(front.kind === 'code' && front.pieces.map(p => p[0]).join('') === 'name: x' && front.end === 2)
  assert.ok(h1.kind === 'heading' && h1.slug === 'hi-there' && h1.line === 3)
  assert.ok(quote.kind === 'quote' && quote.blocks[0].kind === 'paragraph' && plain(quote.blocks[0].kids).split(/\s+/).join(' ') === 'one two')
  const code = quote.blocks[1]
  assert.ok(code.kind === 'code' && code.line === 8)
  assert.deepEqual(code.pieces, [['const', 1], [' a = 1', 0]])
  assert.ok(list.kind === 'list' && list.start === 3 && list.items.length === 2)
  assert.deepEqual([list.items[1].line, list.items[0].end], [15, 14])
  const inner = list.items[0].blocks[1]
  assert.ok(inner.kind === 'list')
  assert.deepEqual(inner.items.map(i => i.done), [true, false])
  assert.ok(h2.kind === 'heading' && h2.slug === 'hi-there-1')
  assert.equal(rule.kind, 'rule')
})

test('tables keep empty cells in place', async () => {
  const t = await only('| a | b\\|c | d |\n|:--|:-:|--:|\n| 1 |  | 3 |\n| | x |\n')
  assert.ok(t.kind === 'table')
  assert.deepEqual(t.align, ['left', 'center', 'right'])
  assert.deepEqual(t.rows.map(r => r.map(plain)), [['a', 'b|c', 'd'], ['1', '', '3'], ['', 'x', '']])
})

test('links lead only to the web, this page or the project', () => {
  assert.deepEqual(linkFrom('docs/a.md', '../src/b%20c.ts#L12'), { kind: 'file', path: 'src/b c.ts', anchor: 'L12' })
  assert.deepEqual(linkFrom('docs/a.md', '/x.md?raw=1'), { kind: 'file', path: 'x.md', anchor: '' })
  assert.deepEqual(linkFrom('docs/a.md', '#top'), { kind: 'here', anchor: 'top' })
  assert.deepEqual(linkFrom('a.md', '//x.dev/y'), { kind: 'web', href: 'https://x.dev/y' })
  for (const bad of ['javascript:alert(1)', 'JAVASCRIPT:x', 'java\tscript:x', 'data:text/html,x', 'file:///etc/passwd', '../../x', 'C:\\x', 'vbscript:x']) assert.equal(linkFrom('a.md', bad), null, bad)
})

test('every word of real files survives', async () => {
  const words = (blocks: Block[]): string =>
    blocks.map(b => ('kids' in b ? plain(b.kids) : 'pieces' in b ? b.pieces.map(p => p[0]).join('') : 'blocks' in b ? words(b.blocks) : 'items' in b ? b.items.map(i => words(i.blocks)).join(' ') : 'rows' in b ? b.rows.flat().map(plain).join(' ') : 'text' in b ? b.text : '')).join(' ')
  for (const path of ['../README.md', '../fixtures/vue-core/README.md', '../fixtures/vue-core/CHANGELOG.md']) {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8').replaceAll('\r\n', '\n')
    const start = performance.now()
    const shown = words(await parse(text))
    assert.ok(performance.now() - start < 2000, path)
    // Link addresses and the names of code languages aren't part of what's read.
    const source = text.replace(/\]\([^)]*\)/g, ']').replace(/^\[[^\]]*\]:.*$/gm, '').replace(/```\w+/g, '')
    const missing = (source.match(/[A-Za-z]{4,}/g) ?? []).filter(w => !shown.includes(w))
    assert.deepEqual(missing, [], path)
  }
})

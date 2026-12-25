import ignore, { type Ignore } from 'ignore'
import type { Folder } from '../core/contracts.ts'

const ALWAYS_SKIPPED = new Set(['.git', '.review', 'node_modules'])

export interface Walked {
  files: string[]
  /** Folders that are repos of their own, such as submodules. Each ends with `/`. */
  nested: string[]
}

/** Every file that isn't ignored, following each folder's `.gitignore`. */
export async function walk(folder: Folder): Promise<Walked> {
  const files: string[] = []
  const nested: string[] = []
  const exclude = await folder.file('.git/info/exclude')
  const root = exclude ? [{ base: '', rules: ignore().add(await exclude.text()) }] : []

  async function visit(dir: string, rules: { base: string; rules: Ignore }[]): Promise<void> {
    const entries = await folder.list(dir)
    if (dir && entries.some(e => e.name === '.git')) nested.push(dir)
    if (entries.some(e => e.name === '.gitignore' && !e.dir)) {
      const file = await folder.file(dir + '.gitignore')
      if (file) rules = [...rules, { base: dir, rules: ignore().add(await file.text()) }]
    }
    await Promise.all(
      entries.map(async e => {
        if (ALWAYS_SKIPPED.has(e.name)) return
        const path = dir + e.name + (e.dir ? '/' : '')
        for (let i = rules.length - 1; i >= 0; i--) {
          const result = rules[i].rules.test(path.slice(rules[i].base.length))
          if (result.ignored) return
          if (result.unignored) break
        }
        if (e.dir) await visit(path, rules)
        else files.push(path)
      }),
    )
  }
  await visit('', root)
  return { files: files.sort(), nested }
}

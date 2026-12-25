/**
 * Says what kind of file a path is. What a file is for comes before its language,
 * so `Button.stories.tsx` is Storybook and `Button.test.tsx` is a test, though both are TypeScript.
 */
const PURPOSES = ['Tests', 'Storybook', 'Type declarations', 'Config', 'Docs', 'Images', 'Fonts', 'Generated', 'Other']

const table = (groups: Record<string, string>) => new Map(Object.entries(groups).flatMap(([kind, words]) => words.split(' ').map(w => [w, kind] as const)))

const FOLDERS = table({
  Generated: '__generated__ generated',
  Storybook: '.storybook',
  Tests: '__tests__ __mocks__ __snapshots__ __fixtures__ test tests e2e cypress',
  Config: '.github .vscode .husky .circleci .idea',
})
const NAMES = table({
  Generated: 'package-lock.json npm-shrinkwrap.json pnpm-lock.yaml yarn.lock bun.lock bun.lockb cargo.lock composer.lock gemfile.lock poetry.lock uv.lock go.sum flake.lock',
  Config: 'package.json pnpm-workspace.yaml turbo.json nx.json vercel.json deno.json cargo.toml pyproject.toml requirements.txt go.mod dockerfile makefile procfile gemfile docker-compose.yml docker-compose.yaml',
  Docs: 'license licence readme changelog contributing authors notice copying',
})
/** The word before the extension, as in `name.test.ts`. */
const MIDDLES = table({
  Generated: 'generated gen min pb',
  Storybook: 'stories story',
  Tests: 'test tests spec e2e cy bench',
  Config: 'config',
})
const EXTENSIONS = table({
  TypeScript: 'ts tsx mts cts',
  JavaScript: 'js jsx mjs cjs',
  CSS: 'css scss sass less styl pcss',
  HTML: 'html htm',
  JSON: 'json jsonc json5',
  YAML: 'yml yaml',
  Vue: 'vue',
  Svelte: 'svelte',
  Astro: 'astro',
  Rust: 'rs',
  Go: 'go',
  Python: 'py pyi ipynb',
  Java: 'java',
  Kotlin: 'kt kts',
  Swift: 'swift',
  'C#': 'cs',
  C: 'c h',
  'C++': 'cpp cc cxx hpp hh',
  Ruby: 'rb',
  PHP: 'php',
  Shell: 'sh bash zsh fish ps1 bat cmd',
  SQL: 'sql',
  GraphQL: 'graphql gql',
  Tests: 'snap feature',
  Config: 'toml ini env conf cfg properties',
  Docs: 'md mdx markdown rst adoc txt pdf',
  Images: 'png jpg jpeg gif svg webp avif ico bmp',
  Fonts: 'woff woff2 ttf otf eot',
  Generated: 'map lock',
})
/** Other languages' habits for naming tests. */
const TEST_NAME = /^test_.+\.py$|_test\.(go|py|rb|exs|dart)$|_spec\.rb$|[a-z\d]Tests?\.(java|kt|cs|swift|php)$/

/** `storyFolders` are folders known to hold a story. The other files in one called `stories` belong to it. */
export function kindOf(path: string, storyFolders?: ReadonlySet<string>): string {
  const cut = path.lastIndexOf('/')
  const name = path.slice(cut + 1)
  const lower = name.toLowerCase()
  const [first, ...rest] = lower.split('.')
  const extension = rest.at(-1) ?? ''
  const middle = rest.length > 1 ? MIDDLES.get(rest.at(-2)!) : undefined

  if (NAMES.get(lower) === 'Generated' || middle === 'Generated' || extension === 'map') return 'Generated'
  let folder: string | undefined
  if (cut > 0)
    for (const part of path.slice(0, cut).split('/')) {
      const kind = FOLDERS.get(part)
      if (kind === 'Generated') return kind
      folder ??= kind
    }
  if (middle === 'Storybook' || middle === 'Tests') return middle
  if (folder === 'Storybook' || (storyFolders?.size && storyFolders.has(path.slice(0, cut)))) return 'Storybook'
  if (folder === 'Tests' || TEST_NAME.test(name)) return 'Tests'
  if (rest.length > 1 && rest.at(-2) === 'd' && /^[mc]?ts$/.test(extension)) return 'Type declarations'
  if (NAMES.has(lower)) return NAMES.get(lower)!
  // A name such as `.gitignore` or `.eslintrc.json` is a setting, whatever it is written in.
  if (!first || folder || middle || /^[tj]sconfig\b/.test(lower)) return 'Config'
  if (!extension) return NAMES.get(first) ?? 'Other'
  return EXTENSIONS.get(extension) ?? `.${extension}`
}

export interface Kinds {
  of: ReadonlyMap<string, string>
  /** The kinds there are, languages first, each with how many files it has. */
  counts: [kind: string, files: number][]
}

/** Chunks stay well under a frame, leaving room to draw and answer the keyboard between them. */
const CHUNK_MS = 4

/**
 * Sorts paths into kinds. The first chunk runs at once, so an ordinary project is finished before it's drawn;
 * the rest of a huge one is given to the browser's scheduler. `done` isn't called if `signal` fires first.
 */
export function sortIntoKinds(paths: string[], signal: AbortSignal, done: (kinds: Kinds) => void) {
  const of = new Map<string, string>()
  const counts = new Map<string, number>()
  const storyFolders = new Set<string>()
  let found = 0
  let sorted = 0
  const chunk = () => {
    if (signal.aborted) return
    const end = performance.now() + CHUNK_MS
    // The clock is read every so often, because reading it costs about as much as sorting a file.
    while (found < paths.length) {
      const path = paths[found++]
      if (/\/stories\/[^/]*\.stor(y|ies)\.[^/]*$|^stories\/[^/]*\.stor(y|ies)\.[^/]*$/.test(path)) storyFolders.add(path.slice(0, path.lastIndexOf('/')))
      if (!(found & 255) && performance.now() > end) return later(chunk, signal)
    }
    while (sorted < paths.length) {
      const path = paths[sorted++]
      const kind = kindOf(path, storyFolders)
      of.set(path, kind)
      counts.set(kind, (counts.get(kind) ?? 0) + 1)
      if (!(sorted & 63) && performance.now() > end) return later(chunk, signal)
    }
    const rank = (kind: string) => PURPOSES.indexOf(kind)
    done({ of, counts: [...counts].sort(([a, n], [b, m]) => rank(a) - rank(b) || m - n || (a < b ? -1 : 1)) })
  }
  chunk()
}

/** Behind typing and scrolling, but ahead of background work, since a list is waiting for it. */
function later(job: () => void, signal: AbortSignal) {
  // Safari doesn't have it yet.
  if ('scheduler' in globalThis) scheduler.postTask(job, { priority: 'user-visible', signal }).catch(() => {})
  else setTimeout(job)
}

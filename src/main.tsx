import { render } from 'preact'
import { fail, openProject } from './state.ts'
import { App } from './ui/App.tsx'

// Whatever no other code handles is at least shown.
addEventListener('unhandledrejection', e => fail(e.reason))

render(<App />, document.getElementById('app')!)

// `cli/open.ts` opens the app with a project, and maybe a file and line in it.
const query = new URLSearchParams(location.search)
const id = query.get('project')
if (id) openProject({ kind: 'served', id, name: query.get('name') ?? id }, query.get('at') ?? '')

// ?stored=<name> opens a test project copied into the browser's own storage.
if (import.meta.env.DEV || import.meta.env.MODE === 'measure') {
  const stored = query.get('stored')
  if (stored) navigator.storage.getDirectory().then(async d => openProject({ kind: 'picked', handle: await d.getDirectoryHandle(stored) }))
}

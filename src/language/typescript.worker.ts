import { wasmURL } from '@typescript/typescript-wasip1-wasm'
import type { LanguageProvider } from '../core/contracts.ts'
import { connect, serve } from '../core/rpc.ts'
import { loadWasm } from '../core/wasm.ts'
import { type FolderSpec, openFolder } from '../folder/folder.ts'
import type { Files } from './projectFiles.ts'
import { restarting } from './restart.ts'
import { TypeScriptProvider } from './typescript.ts'

let provider: ReturnType<typeof restarting<TypeScriptProvider>>
const start = {
  /** `port` leads to the worker that reads the repo. */
  open(spec: FolderSpec, port: MessagePort) {
    const source = connect<Files>(port)
    const compiled = loadWasm(wasmURL)
    provider = restarting(async () => TypeScriptProvider.create(await compiled, source, await openFolder(spec)))
    return provider.ready().then(() => {})
  },
}
export type TypeScriptWorker = typeof start & Omit<LanguageProvider, 'name' | 'supports'>

serve(
  new Proxy(start, {
    get: (own, name) =>
      name in own
        ? own[name as keyof typeof own]
        : (...args: unknown[]) => provider.call(String(name), args),
  }),
  { oneAtATime: true },
)

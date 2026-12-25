import type { CodeSource } from '../core/contracts.ts'
import { serve } from '../core/rpc.ts'
import { loadWasm } from '../core/wasm.ts'
import { type FolderSpec, openFolder } from '../folder/folder.ts'
import type { SyncRead } from './reader.ts'
import { LocalRepo } from './repo.ts'
import wasmUrl from './git.wasm?url'

const syncRead = (file: File): SyncRead => {
  const reader = new FileReaderSync()
  return (offset, length) => new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, offset + length)))
}

let repo: Promise<LocalRepo>
const start = {
  open(spec: FolderSpec) {
    repo = Promise.all([openFolder(spec), loadWasm(wasmUrl)]).then(([folder, wasm]) => new LocalRepo(folder, wasm, syncRead))
    return repo.then(() => {})
  },
  /** Lets another worker read the repo directly. */
  connect(port: MessagePort) {
    serve(api, { port })
  },
}
export type RepoWorker = typeof start & CodeSource

const api: object = new Proxy(start, {
  get: (own, name) =>
    name in own
      ? own[name as keyof typeof own]
      : async (...args: unknown[]) => ((await repo) as unknown as Record<PropertyKey, (...a: unknown[]) => unknown>)[name](...args),
})
serve(api)

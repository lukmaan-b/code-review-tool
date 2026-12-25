/** Remembers the last folder, which the browser can only store as a handle in IndexedDB. */
const KEY = 'last-folder'

function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('code-review', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('kv')
    open.onsuccess = () => resolve(open.result.transaction('kv', mode).objectStore('kv'))
    open.onerror = () => reject(open.error)
  })
}

export async function lastFolder(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const get = (await store('readonly')).get(KEY)
    return await new Promise(resolve => {
      get.onsuccess = () => resolve(get.result ?? null)
      get.onerror = () => resolve(null)
    })
  } catch {
    return null
  }
}

export async function rememberFolder(handle: FileSystemDirectoryHandle) {
  try {
    ;(await store('readwrite')).put(handle, KEY)
  } catch {}
}

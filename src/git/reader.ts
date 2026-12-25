/** Talks to the WebAssembly Git reader. */
interface Exports {
  memory: WebAssembly.Memory
  alloc(length: number): number
  result_ptr(): number
  result_len(): number
  add_pack(idx: number, length: number, packSize: number): number
  add_loose(data: number, length: number): number
  read_blob(id: number, length: number): number
  compare(ids: number, length: number): number
  log(tips: number, length: number, limit: number): number
  merge_base(ids: number, length: number): number
  diff_lines(texts: number, length: number, split: number): number
}
const OK = 0
const MISSING = 1

/** Reads part of a pack file without waiting. */
export type SyncRead = (offset: number, length: number) => Uint8Array

const utf8 = new TextDecoder()
export const ZERO = '0'.repeat(40)

/** An object too large to unpack in the browser. */
export class TooLarge extends Error {}

export class GitReader {
  /** Names of the packs added so far. */
  readonly packs = new Set<string>()
  /** Set when this reader can't be used any more: it crashed, or a pack it needs was deleted. */
  broken = false
  #wasm: Exports
  #reads: SyncRead[] = []
  #loadLoose: (id: string) => Promise<Uint8Array | null>
  #loading = new Map<string, Promise<void>>()

  constructor(module: WebAssembly.Module, loadLoose: (id: string) => Promise<Uint8Array | null>) {
    this.#loadLoose = loadLoose
    const host = {
      // An error thrown through WebAssembly would leave it half way through a call, so report it instead.
      read_pack: (pack: number, offset: number, length: number, ptr: number) => {
        try {
          const data = this.#reads[pack](offset, length)
          new Uint8Array(this.#wasm.memory.buffer).set(data, ptr)
          return data.length === length ? 1 : 0
        } catch {
          this.broken = true
          return 0
        }
      },
    }
    this.#wasm = new WebAssembly.Instance(module, { host }).exports as unknown as Exports
  }

  addPack(idx: Uint8Array, size: number, read: SyncRead) {
    this.#reads.push(read)
    if (this.#call(w => w.add_pack(this.#give(idx), idx.length, size)) !== OK) {
      this.#reads.pop()
      throw this.#error()
    }
  }

  blob(id: string) {
    return this.#run([id], (w, ids, n) => w.read_blob(ids, n))
  }

  /** Every file that differs between two commits. `ZERO` stands for no files. */
  async compare(from: string, to: string): Promise<{ path: string; from: string; to: string }[]> {
    const data = await this.#run([from, to], (w, ids, n) => w.compare(ids, n))
    const out = []
    for (let at = 0; at < data.length; ) {
      const nul = data.indexOf(0, at)
      out.push({
        path: utf8.decode(data.subarray(at, nul)),
        from: toHex(data.subarray(nul + 1, nul + 21)),
        to: toHex(data.subarray(nul + 21, nul + 41)),
      })
      at = nul + 41
    }
    return out
  }

  async log(tips: string[], limit: number) {
    const text = utf8.decode(await this.#run(tips, (w, ids, n) => w.log(ids, n, limit)))
    return text
      .split('\n')
      .slice(0, -1)
      .map(record => {
        const nul = record.indexOf('\0')
        const [id, parents, time, ...author] = record.slice(0, nul).split(' ')
        return {
          id,
          parents: parents ? parents.split(',') : [],
          time: Number(time),
          author: author.join(' '),
          subject: record.slice(nul + 1),
        }
      })
  }

  async mergeBase(a: string, b: string) {
    const id = await this.#run([a, b], (w, ids, n) => w.merge_base(ids, n))
    return id.length ? toHex(id) : null
  }

  diffLines(before: Uint8Array, after: Uint8Array): Uint32Array<ArrayBuffer> {
    const both = new Uint8Array(before.length + after.length)
    both.set(before)
    both.set(after, before.length)
    this.#call(w => w.diff_lines(this.#give(both), both.length, before.length))
    return new Uint32Array(this.#result().buffer)
  }

  /** Runs a call, loading the loose objects it asks for until it can finish. */
  async #run(ids: string[], call: (wasm: Exports, ptr: number, length: number) => number): Promise<Uint8Array<ArrayBuffer>> {
    const input = fromHex(ids.join(''))
    let last = ''
    for (;;) {
      const code = this.#call(w => call(w, this.#give(input), input.length))
      const result = this.#result()
      if (code === OK) return result
      if (code !== MISSING) throw this.#error()
      const id = toHex(result)
      if (id === last) throw new Error(`Git object ${id.slice(0, 8)} is missing`)
      last = id
      await this.#load(id)
    }
  }

  #load(id: string) {
    let job = this.#loading.get(id)
    if (!job) {
      job = this.#loadLoose(id)
        .then(data => {
          const input = new Uint8Array(20 + (data?.length ?? 0))
          input.set(fromHex(id))
          if (data) input.set(data, 20)
          if (this.#call(w => w.add_loose(this.#give(input), input.length)) !== OK) throw this.#error()
        })
        .finally(() => this.#loading.delete(id))
      this.#loading.set(id, job)
    }
    return job
  }

  #call(run: (wasm: Exports) => number) {
    let code
    try {
      code = run(this.#wasm)
    } catch {
      this.broken = true
      throw new Error('The Git reader stopped unexpectedly')
    }
    // Checked here because an answer made without the pack can look like a good one with commits left out.
    if (this.broken) throw new Error('Part of the Git history can’t be read at the moment')
    return code
  }

  #error() {
    const message = utf8.decode(this.#result())
    return message === 'too large' ? new TooLarge(message) : new Error(`Couldn’t read the Git history: ${message}`)
  }

  #give(data: Uint8Array) {
    const ptr = this.#wasm.alloc(data.length)
    new Uint8Array(this.#wasm.memory.buffer).set(data, ptr)
    return ptr
  }

  #result() {
    const ptr = this.#wasm.result_ptr()
    return new Uint8Array(this.#wasm.memory.buffer).slice(ptr, ptr + this.#wasm.result_len())
  }
}

export function toHex(bytes: Uint8Array) {
  let s = ''
  for (const b of bytes) s += (b < 16 ? '0' : '') + b.toString(16)
  return s
}
export function fromHex(hex: string) {
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}
